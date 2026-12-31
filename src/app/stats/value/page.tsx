import type { Metadata } from "next";
import Link from "next/link";
import { ROLES, valueReport, type SubValue, type ValueReport } from "@/db/value";
import { addPrice, addSubscription, editSubscription, removePrice, removeSubscription } from "./actions";

export const metadata: Metadata = { title: "Value · SpineFind" };

const card = "rounded-xl border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const field = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-base dark:border-stone-700 dark:bg-stone-900";
const button = "shrink-0 rounded-lg bg-stone-900 px-3 py-2 text-sm font-medium text-white dark:bg-stone-100 dark:text-stone-900";
const money = (pence: number) => (pence / 100).toLocaleString("en-GB", { style: "currency", currency: "GBP" });
const hours = (minutes: number) => (minutes >= 600 ? `${Math.round(minutes / 60)} h` : `${(minutes / 60).toFixed(1)} h`);
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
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
        <Notice sp={sp} />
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
        <section className={`${card} space-y-3`}>
          <div>
            <h2 className="font-semibold">Not priced yet</h2>
            <p className="text-xs text-stone-500">Watched in this period with no subscription paying for it. Add a price, or 0 for free-to-air.</p>
          </div>
          <ul className="divide-y divide-stone-200 dark:divide-stone-800">
            {r.unpriced.map((u) => (
              <li key={u.formatId}>
                <details className="group py-2">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block font-medium">{u.name}</span>
                      <span className="block text-xs text-stone-500">{watched(u.films, u.episodes, u.minutes)}</span>
                    </span>
                    <span className="shrink-0 rounded px-2 py-1 text-xs text-stone-500 group-open:bg-stone-100 dark:group-open:bg-stone-800">Add price</span>
                  </summary>
                  <form action={addSubscription} className="mt-2 space-y-2 rounded-lg bg-stone-50 p-3 dark:bg-stone-950">
                    <input type="hidden" name="period" value={p} />
                    <input type="hidden" name="name" value={u.name} />
                    <input type="hidden" name="format" value={u.formatId} />
                    <PriceFields />
                    <button type="submit" className={button}>Add {u.name}</button>
                  </form>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Edit r={r} p={p} />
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

function PriceFields({ defaultFrom }: { defaultFrom?: string }) {
  return (
    <>
      <div className="flex gap-2">
        <label className="flex-1 text-xs text-stone-600 dark:text-stone-400">Price (£)
          <input name="price" inputMode="decimal" required placeholder="9.99" className={field} />
        </label>
        <label className="w-32 text-xs text-stone-600 dark:text-stone-400">Paid
          <select name="per" defaultValue="month" className={field}>
            <option value="month">monthly</option>
            <option value="year">yearly</option>
          </select>
        </label>
      </div>
      <div className="flex items-end gap-3">
        <label className="flex-1 text-xs text-stone-600 dark:text-stone-400">From
          <input type="date" name="from" required defaultValue={defaultFrom ?? today()} className={field} />
        </label>
        <label className="flex items-center gap-2 pb-2.5 text-xs text-stone-600 dark:text-stone-400">
          <input type="checkbox" name="estimated" className="size-4" /> Estimated
        </label>
      </div>
    </>
  );
}

function SubscriptionFields({ s, r }: { s?: SubValue; r: ValueReport }) {
  const bundles = [...new Set(r.subs.map((x) => x.bundle).filter(Boolean))] as string[];
  return (
    <>
      <div className="flex gap-2">
        <label className="flex-1 text-xs text-stone-600 dark:text-stone-400">Name
          <input name="name" required defaultValue={s?.name} placeholder="Prime Video" className={field} />
        </label>
        <label className="w-36 text-xs text-stone-600 dark:text-stone-400">Bundle
          <input name="bundle" list="bundles" defaultValue={s?.bundle ?? ""} placeholder="none" className={field} />
        </label>
      </div>
      <datalist id="bundles">{bundles.map((b) => <option key={b} value={b} />)}</datalist>
      <label className="block text-xs text-stone-600 dark:text-stone-400">What it is
        <select name="role" defaultValue={s?.role ?? "service"} className={field}>
          {ROLES.map((x) => <option key={x.role} value={x.role}>{x.label}</option>)}
        </select>
      </label>
      <fieldset className="text-xs text-stone-600 dark:text-stone-400">
        <legend>Pays for watches logged as</legend>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1.5">
          {r.formats.map((f) => (
            <label key={f.id} className="flex items-center gap-1.5 text-sm text-stone-800 dark:text-stone-200">
              <input type="checkbox" name="format" value={f.id} defaultChecked={s?.formatIds.includes(f.id)} className="size-4" /> {f.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <label className="w-44 text-xs text-stone-600 dark:text-stone-400">Ended (blank if ongoing)
          <input type="date" name="ended" defaultValue={s?.endedOn ?? ""} className={field} />
        </label>
        <label className="flex-1 text-xs text-stone-600 dark:text-stone-400">Notes
          <input name="notes" defaultValue={s?.notes ?? ""} className={field} />
        </label>
      </div>
    </>
  );
}

function Edit({ r, p }: { r: ValueReport; p: string }) {
  return (
    <section className={`${card} space-y-3`} id="edit">
      <h2 className="font-semibold">Edit subscriptions</h2>
      <ul className="divide-y divide-stone-200 dark:divide-stone-800">
        {r.subs.map((s) => (
          <li key={s.id}>
            <details className="group py-2">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block font-medium">{s.bundle ? `${s.bundle} · ${s.name}` : s.name}</span>
                  <span className="block text-xs text-stone-500">
                    {money(s.prices.at(-1)?.pence ?? 0)} a month since {s.prices.at(-1)?.fromDate}{s.endedOn && `, ended ${s.endedOn}`}
                  </span>
                </span>
                <span className="shrink-0 rounded px-2 py-1 text-xs text-stone-500 group-open:bg-stone-100 dark:group-open:bg-stone-800">Edit</span>
              </summary>
              <div className="mt-2 space-y-3 rounded-lg bg-stone-50 p-3 dark:bg-stone-950">
                <form action={editSubscription.bind(null, s.id)} className="space-y-2">
                  <input type="hidden" name="period" value={p} />
                  <SubscriptionFields s={s} r={r} />
                  <button type="submit" className={button}>Save</button>
                </form>
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-stone-600 dark:text-stone-400">Prices</p>
                  <ul className="space-y-1 text-sm">
                    {s.prices.map((x) => (
                      <li key={x.fromDate} className="flex items-center justify-between gap-2">
                        <span>From {x.fromDate}: {money(x.pence)} a month{x.estimated && " (estimated)"}</span>
                        {s.prices.length > 1 && (
                          <form action={removePrice.bind(null, s.id, x.fromDate)}>
                            <input type="hidden" name="period" value={p} />
                            <button type="submit" className="text-xs text-stone-500 underline">Remove</button>
                          </form>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
                <form action={addPrice.bind(null, s.id)} className="space-y-2">
                  <input type="hidden" name="period" value={p} />
                  <p className="text-xs font-medium text-stone-600 dark:text-stone-400">New price (or correct one: same start date replaces it)</p>
                  <PriceFields />
                  <button type="submit" className={button}>Add price</button>
                </form>
                <form action={removeSubscription.bind(null, s.id)} className="text-right">
                  <input type="hidden" name="period" value={p} />
                  <input type="hidden" name="confirm" value="yes" />
                  <button type="submit" className="rounded bg-red-700 px-2 py-1 text-xs text-white">Delete {s.name}</button>
                </form>
              </div>
            </details>
          </li>
        ))}
        <li>
          <details className="group py-2" open={r.subs.length === 0}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
              <span className="font-medium">Add a subscription</span>
              <span className="shrink-0 rounded px-2 py-1 text-xs text-stone-500 group-open:bg-stone-100 dark:group-open:bg-stone-800">Add</span>
            </summary>
            <form action={addSubscription} className="mt-2 space-y-2 rounded-lg bg-stone-50 p-3 dark:bg-stone-950">
              <input type="hidden" name="period" value={p} />
              <SubscriptionFields r={r} />
              <PriceFields />
              <button type="submit" className={button}>Add subscription</button>
            </form>
          </details>
        </li>
      </ul>
    </section>
  );
}

function Notice({ sp }: { sp: Record<string, string | string[] | undefined> }) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const error = one(sp.error).slice(0, 200);
  const saved = one(sp.saved).slice(0, 80);
  if (error) return <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:bg-rose-950 dark:text-rose-200">{error}</p>;
  if (saved) return <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Saved {saved}.</p>;
  return null;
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
