import type { Metadata } from "next";
import Link from "next/link";
import { valueReport, type SubValue } from "@/db/value";

export const metadata: Metadata = { title: "Value · SpineFind" };

const card = "rounded-xl border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const money = (pence: number) => (pence / 100).toLocaleString("en-GB", { style: "currency", currency: "GBP" });
const hours = (minutes: number) => (minutes >= 600 ? `${Math.round(minutes / 60)} h` : `${(minutes / 60).toFixed(1)} h`);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
/** A cinema ticket (~£12 for a two-hour film) is the yardstick: green well under, red over. */
const rating = (perHour: number) =>
  perHour <= 150 ? "text-emerald-700 dark:text-emerald-400" : perHour <= 400 ? "text-amber-700 dark:text-amber-400" : "text-rose-700 dark:text-rose-400";

export default async function ValuePage({ searchParams }: PageProps<"/stats/value">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const p = /^\d{4}$/.test(one(sp.period)) ? one(sp.period) : "12m";
  const r = await valueReport(p);
  const paid = r.subs.filter((s) => s.months > 0);
  const total = paid.reduce((n, s) => n + (s.role === "extra" ? 0 : s.total), 0);
  const untracked = paid.filter((s) => s.role === "untracked").reduce((n, s) => n + s.total, 0);
  const minutes = paid.filter((s) => s.role === "service").reduce((n, s) => n + s.minutes, 0);
  const perHour = minutes ? ((total - untracked) * 60) / minutes : 0;

  // One card per bundle; a subscription on its own is its own card. Dearest first.
  const groups = new Map<string, SubValue[]>();
  for (const s of paid) groups.set(s.bundle ?? `#${s.id}`, [...(groups.get(s.bundle ?? `#${s.id}`) ?? []), s]);
  const order = { service: 0, untracked: 1, extra: 2 };
  const cards = [...groups.entries()]
    .map(([key, parts]) => ({
      key, name: parts[0].bundle ?? parts[0].name, bundled: !!parts[0].bundle,
      parts: parts.sort((a, b) => order[a.role] - order[b.role] || b.total - a.total),
      total: parts.reduce((n, s) => n + (s.role === "extra" ? 0 : s.total), 0),
      months: Math.max(...parts.map((s) => s.months)),
    }))
    .sort((a, b) => b.total - a.total);

  return (
    <main className="mx-auto w-full min-w-0 max-w-3xl flex-1 space-y-5 px-4 py-6">
      <header className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Value<span className="font-normal text-stone-500"> · {r.label}</span></h1>
          <Link href="/stats" className="shrink-0 text-sm text-stone-600 underline dark:text-stone-400">← Stats</Link>
        </div>
        <nav className="flex flex-wrap gap-1.5" aria-label="Period">
          <Chip label="Last 12 months" href="/stats/value" active={p === "12m"} />
          {r.years.map((y) => <Chip key={y} label={String(y)} href={`/stats/value?period=${y}`} active={p === String(y)} />)}
        </nav>
      </header>

      <section className={`${card} grid grid-cols-3 gap-3 text-center`}>
        <Figure value={money(total)} label="paid" />
        <Figure value={hours(minutes)} label="watched" />
        <Figure value={minutes ? money(perHour) : "–"} label={untracked ? "an hour, sport aside" : "an hour"} />
      </section>
      <p className="-mt-2 text-xs text-stone-500">
        Hours are the films and TV episodes you&apos;ve logged on each service, using TMDB running times. A cinema ticket works out at around £6 an hour,
        so <span className="text-emerald-700 dark:text-emerald-400">green</span> is good value, <span className="text-rose-700 dark:text-rose-400">red</span> poor.
      </p>

      {cards.length === 0 && <p className={`${card} text-sm text-stone-600 dark:text-stone-400`}>No subscriptions paid for in this period. Add one below.</p>}

      {cards.map((c) => (
        <section key={c.key} className={`${card} space-y-3`}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-semibold">{c.name}</h2>
            <span className="text-sm text-stone-600 dark:text-stone-400">{money(c.total)}{c.months > 1 && ` · ${money(c.total / c.months)} a month`}</span>
          </div>
          <ul className="divide-y divide-stone-200 dark:divide-stone-800">
            {c.parts.map((s) => <Part key={s.id} s={s} bundled={c.bundled} />)}
          </ul>
        </section>
      ))}

      {r.unpriced.length > 0 && (
        <p className={`${card} text-sm text-stone-600 dark:text-stone-400`}>
          Not priced yet: {r.unpriced.map((u) => u.name).join(", ")}.{" "}
          <Link href="/manage/subscriptions" className="underline">Add their prices</Link>.
        </p>
      )}
      <p className="text-right text-sm"><Link href="/manage/subscriptions" className="text-stone-600 underline dark:text-stone-400">Edit subscriptions and prices</Link></p>
    </main>
  );
}

function watched(films: number, episodes: number, minutes: number) {
  const bits = [films ? plural(films, "film") : "", episodes ? plural(episodes, "episode") : ""].filter(Boolean);
  return bits.length ? `${bits.join(" · ")} · ${hours(minutes)}` : "Nothing logged";
}

function Part({ s, bundled }: { s: SubValue; bundled: boolean }) {
  const monthly = s.months ? s.total / s.months : 0;
  const watches = s.films + s.episodes;
  const perHour = s.minutes ? (s.total * 60) / s.minutes : 0;
  return (
    <li className="flex items-start justify-between gap-3 py-2.5">
      <div className="min-w-0 space-y-0.5">
        <p className="font-medium">
          {bundled ? s.name : s.formats.join(", ") || s.name}
          {s.estimated && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-normal text-amber-800 dark:bg-amber-950 dark:text-amber-300">estimated</span>}
        </p>
        {bundled && s.role === "service" && s.formats.length > 0 && <p className="text-xs text-stone-500">{s.formats.join(", ")}</p>}
        <p className="text-xs text-stone-600 dark:text-stone-400">
          {money(monthly)} a month
          {s.role !== "extra" && s.shared > 0 && ` (incl. ${money(s.shared / s.months)} of the extras)`}
          {s.months > 1 && ` · ${plural(s.months, "month")}`}
          {s.endedOn && ` · ended ${new Date(s.endedOn).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`}
        </p>
        <p className="text-xs text-stone-600 dark:text-stone-400">
          {s.role === "extra" ? "Shared across the rest of the bundle"
            : s.role === "untracked" ? "Not logged in SpineFind"
            : s.formats.length === 0 ? "No viewing formats chosen: pick them under Edit subscriptions"
            : watched(s.films, s.episodes, s.minutes)}
        </p>
        {s.notes && <p className="text-xs text-stone-500">{s.notes}</p>}
      </div>
      {s.role === "service" && s.formats.length > 0 && (
        <div className="shrink-0 text-right">
          {s.minutes ? (
            <>
              <p className={`text-lg font-semibold tabular-nums ${rating(perHour)}`}>{money(perHour)}</p>
              <p className="text-[11px] text-stone-500">an hour · {money(s.total / watches)} a watch</p>
            </>
          ) : s.total > 0 ? <p className="text-sm font-medium text-rose-700 dark:text-rose-400">Unused</p> : null}
        </div>
      )}
    </li>
  );
}

function Chip({ label, href, active }: { label: string; href: string; active: boolean }) {
  return (
    <Link href={href} aria-current={active ? "page" : undefined}
      className={`rounded-full border px-3 py-1 text-sm ${active ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-300 text-stone-700 dark:border-stone-700 dark:text-stone-300"}`}>
      {label}
    </Link>
  );
}

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <p className="text-xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-stone-500">{label}</p>
    </div>
  );
}
