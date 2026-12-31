import "server-only";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from ".";
import { subscriptionFormats, subscriptionPrices, subscriptions, viewingFormats } from "./schema";

/**
 * Value for money from subscriptions: what each one cost over a period against the hours watched on
 * its formats. Costs are counted per calendar month, to whatever was being paid for at its end. A bundle's "extra" parts (Multiscreen, HD) have their cost shared across its other parts in
 * proportion to their price, sport included, because they make all of it better.
 */

export type Role = "service" | "extra" | "untracked";
export const ROLES: { role: Role; label: string }[] = [
  { role: "service", label: "Counts against what I watch" },
  { role: "extra", label: "Extra, shared across the bundle (Multiscreen, HD)" },
  { role: "untracked", label: "Paid for but not logged (sport)" },
];

/** Minutes assumed when TMDB has no runtime. */
const FILM_MINUTES = 105;
const EPISODE_MINUTES = 45;

export type Price = { fromDate: string; pence: number; estimated: boolean };
export type SubValue = {
  id: number; name: string; bundle: string | null; role: Role; endedOn: string | null; notes: string | null;
  prices: Price[]; formatIds: number[]; formats: string[];
  /** Months of the period it was paid for, its own cost, its share of the bundle's extras, and the two together. */
  months: number; own: number; shared: number; total: number;
  /** A price used in the period is a guess. */
  estimated: boolean;
  films: number; episodes: number; minutes: number;
};
export type Unpriced = { formatId: number; name: string; films: number; episodes: number; minutes: number };
export type ValueReport = {
  label: string; from: string; to: string; months: string[];
  subs: SubValue[];
  /** Formats you watched on in the period with nothing paying for them (free-to-air, or not set up yet). */
  unpriced: Unpriced[];
  /** Streaming and TV formats, for the edit forms. */
  formats: { id: number; name: string }[];
  years: number[];
};

type Agg = { format_id: number; m: string; n: number; minutes: number };

const ym = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
const monthEnd = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
};

/** The months of a period: "12m" (the last twelve, this one included) or a year. */
function period(p: string): { label: string; months: string[] } {
  const now = new Date();
  if (/^\d{4}$/.test(p)) {
    const y = Number(p);
    const last = y === now.getUTCFullYear() ? now.getUTCMonth() : 11;
    return { label: p, months: Array.from({ length: last + 1 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`) };
  }
  const months = Array.from({ length: 12 }, (_, i) => ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1))));
  return { label: "Last 12 months", months };
}

/**
 * The price in force at the end of a month, if it was being paid for then. Going by the month's end means
 * a switch mid-month (Netflix moving to Virgin Media) counts that month once, to the new one.
 */
function priceIn(prices: Price[], endedOn: string | null, m: string): Price | undefined {
  const end = monthEnd(m);
  if (endedOn && endedOn < end) return undefined;
  return prices.filter((p) => p.fromDate <= end).at(-1);
}

export async function valueReport(p: string): Promise<ValueReport> {
  const { label, months } = period(p);
  const from = `${months[0]}-01`;
  const to = monthEnd(months.at(-1)!);
  const run = <T>(q: SQL) => db.execute<T & Record<string, unknown>>(q).then((r) => r.rows as T[]);

  const [subRows, priceRows, formatRows, formats, films, episodes, firstPrice] = await Promise.all([
    db.select().from(subscriptions).orderBy(subscriptions.bundle, subscriptions.id),
    db.select().from(subscriptionPrices).orderBy(subscriptionPrices.fromDate),
    db.select().from(subscriptionFormats),
    run<{ id: number; name: string }>(sql`select id, name from viewing_formats where kind in ('streaming', 'tv') order by lower(name)`),
    run<Agg>(sql`
      select w.format_id, to_char(w.watched_on, 'YYYY-MM') m, count(*)::int n,
             sum(coalesce(nullif(f.runtime_minutes, 0), ${FILM_MINUTES}))::int minutes
      from watches w left join films f on f.tmdb_id = w.tmdb_id
      where w.watched_on between ${from}::date and ${to}::date group by 1, 2`),
    run<Agg>(sql`
      select t.format_id, to_char(t.watched_on, 'YYYY-MM') m, count(*)::int n,
             sum(coalesce(nullif(e.runtime, 0), ${EPISODE_MINUTES}))::int minutes
      from tv_watches t
      left join tv_episodes e on e.tmdb_tv_id = t.tmdb_tv_id and e.season_number = t.season_number and e.episode_number = t.episode_number
      where t.watched_on between ${from}::date and ${to}::date group by 1, 2`),
    run<{ y: number | null }>(sql`select extract(year from min(from_date))::int y from subscription_prices`),
  ]);

  const formatName = new Map(formats.map((f) => [f.id, f.name]));
  const subs: SubValue[] = subRows.map((s) => {
    const prices = priceRows.filter((r) => r.subscriptionId === s.id).map((r) => ({ fromDate: r.fromDate, pence: r.monthlyPence, estimated: r.estimated }));
    const formatIds = formatRows.filter((r) => r.subscriptionId === s.id).map((r) => r.formatId);
    return {
      id: s.id, name: s.name, bundle: s.bundle, role: (ROLES.some((r) => r.role === s.role) ? s.role : "service") as Role,
      endedOn: s.endedOn, notes: s.notes, prices, formatIds,
      formats: formatIds.map((id) => formatName.get(id) ?? "?").sort(),
      months: 0, own: 0, shared: 0, total: 0, estimated: false, films: 0, episodes: 0, minutes: 0,
    };
  });

  // Watches, per format and month.
  const covered = new Set<string>();
  const add = (rows: Agg[], field: "films" | "episodes") => {
    for (const r of rows) {
      for (const s of subs) {
        if (s.role !== "service" || !s.formatIds.includes(r.format_id) || !priceIn(s.prices, s.endedOn, r.m)) continue;
        s[field] += r.n;
        s.minutes += r.minutes;
        covered.add(`${r.format_id}|${r.m}`);
      }
    }
  };
  add(films, "films");
  add(episodes, "episodes");

  // Costs, month by month, with each bundle's extras shared out.
  for (const m of months) {
    const live = subs.flatMap((s) => {
      const price = priceIn(s.prices, s.endedOn, m);
      return price ? [{ s, price }] : [];
    });
    for (const { s, price } of live) {
      s.months++;
      s.own += price.pence;
      if (price.estimated) s.estimated = true;
    }
    const bundles = new Set(live.map((x) => x.s.bundle).filter((b): b is string => !!b));
    for (const b of bundles) {
      const parts = live.filter((x) => x.s.bundle === b);
      const extras = parts.filter((x) => x.s.role === "extra").reduce((n, x) => n + x.price.pence, 0);
      const rest = parts.filter((x) => x.s.role !== "extra");
      const base = rest.reduce((n, x) => n + x.price.pence, 0);
      for (const x of rest) x.s.shared += base ? (extras * x.price.pence) / base : extras / rest.length;
    }
  }
  for (const s of subs) s.total = s.role === "extra" ? s.own : s.own + s.shared;

  const unpricedMap = new Map<number, Unpriced>();
  const note = (rows: Agg[], field: "films" | "episodes") => {
    for (const r of rows) {
      if (!formatName.has(r.format_id) || covered.has(`${r.format_id}|${r.m}`)) continue;
      const u = unpricedMap.get(r.format_id) ?? { formatId: r.format_id, name: formatName.get(r.format_id)!, films: 0, episodes: 0, minutes: 0 };
      u[field] += r.n;
      u.minutes += r.minutes;
      unpricedMap.set(r.format_id, u);
    }
  };
  note(films, "films");
  note(episodes, "episodes");

  const thisYear = new Date().getUTCFullYear();
  const start = firstPrice[0]?.y ?? thisYear;
  return {
    label, from, to, months, subs,
    unpriced: [...unpricedMap.values()].sort((a, b) => b.minutes - a.minutes),
    formats,
    years: Array.from({ length: thisYear - start + 1 }, (_, i) => thisYear - i),
  };
}

export type SubscriptionInput = { name: string; bundle: string | null; role: Role; endedOn: string | null; notes: string | null; formatIds: number[] };

export async function createSubscription(input: SubscriptionInput, price: Price): Promise<number> {
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(subscriptions).values({
      name: input.name, bundle: input.bundle, role: input.role, endedOn: input.endedOn, notes: input.notes,
    }).returning({ id: subscriptions.id });
    await tx.insert(subscriptionPrices).values({ subscriptionId: row.id, fromDate: price.fromDate, monthlyPence: price.pence, estimated: price.estimated });
    if (input.formatIds.length) await tx.insert(subscriptionFormats).values(input.formatIds.map((formatId) => ({ subscriptionId: row.id, formatId })));
    return row.id;
  });
}

export async function updateSubscription(id: number, input: SubscriptionInput): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(subscriptions).set({
      name: input.name, bundle: input.bundle, role: input.role, endedOn: input.endedOn, notes: input.notes, updatedAt: new Date(),
    }).where(eq(subscriptions.id, id));
    await tx.delete(subscriptionFormats).where(eq(subscriptionFormats.subscriptionId, id));
    if (input.formatIds.length) await tx.insert(subscriptionFormats).values(input.formatIds.map((formatId) => ({ subscriptionId: id, formatId })));
  });
}

/** Adds a price from a date, or replaces the one already starting that day. */
export async function setPrice(id: number, price: Price): Promise<void> {
  await db.insert(subscriptionPrices)
    .values({ subscriptionId: id, fromDate: price.fromDate, monthlyPence: price.pence, estimated: price.estimated })
    .onConflictDoUpdate({
      target: [subscriptionPrices.subscriptionId, subscriptionPrices.fromDate],
      set: { monthlyPence: price.pence, estimated: price.estimated },
    });
}

/** Removes one price, never the last one (a subscription always has a start). */
export async function deletePrice(id: number, fromDate: string): Promise<void> {
  const rows = await db.select({ d: subscriptionPrices.fromDate }).from(subscriptionPrices).where(eq(subscriptionPrices.subscriptionId, id));
  if (rows.length < 2) return;
  await db.delete(subscriptionPrices).where(and(eq(subscriptionPrices.subscriptionId, id), eq(subscriptionPrices.fromDate, fromDate)));
}

export async function deleteSubscription(id: number): Promise<void> {
  await db.delete(subscriptions).where(eq(subscriptions.id, id));
}

/** Keeps only ids of streaming/TV formats. */
export async function validFormatIds(ids: number[]): Promise<number[]> {
  if (!ids.length) return [];
  const rows = await db.select({ id: viewingFormats.id, kind: viewingFormats.kind }).from(viewingFormats).where(inArray(viewingFormats.id, ids));
  return rows.filter((r) => r.kind === "streaming" || r.kind === "tv").map((r) => r.id);
}
