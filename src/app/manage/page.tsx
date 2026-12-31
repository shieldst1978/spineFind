import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { importsPending } from "@/db/imports";
import { valueReport } from "@/db/value";

export const metadata: Metadata = { title: "Manage · SpineFind" };

/** The occasional jobs, in one place, each with a count of what's waiting. */
export default async function ManagePage() {
  await connection();
  const [matches, imports, value, seen] = await Promise.all([
    db.execute<{ review: number; unmatched: number }>(sql`
      select count(*) filter (where status = 'review')::int as review, count(*) filter (where status = 'unmatched')::int as unmatched
      from tmdb_matches`).then((r) => r.rows[0] ?? { review: 0, unmatched: 0 }),
    importsPending(),
    valueReport("12m"),
    // Owned films with no watch and not marked seen: what "Seen before?" lists.
    db.execute<{ n: number }>(sql`select count(*)::int as n from assistant_films where owned and not watched`).then((r) => r.rows[0]?.n ?? 0),
  ]);
  const unpriced = value.unpriced.length;
  const rows: { href: string; title: string; about: string; badge?: string }[] = [
    {
      href: imports ? "/review?view=netflix" : "/review",
      title: "Review matches",
      about: "Check how films were matched to TMDB, and decide on films from your Netflix history.",
      badge: [imports && `${imports} from Netflix`, matches.review && `${matches.review} to check`].filter(Boolean).join(" · "),
    },
    {
      href: "/seen",
      title: "Seen before?",
      about: "Tick films you own and saw before you kept a log, so Pick, Stats and Ask count them.",
      badge: seen ? `${seen.toLocaleString("en-GB")} not marked` : "",
    },
    {
      href: "/manage/subscriptions",
      title: "Subscriptions",
      about: `What you pay for each service, for the Value page. ${value.subs.length} set up.`,
      badge: unpriced ? `${unpriced} not priced` : "",
    },
    {
      href: "/settings",
      title: "Settings",
      about: "Your streaming services (for Pick and the watchlist) and IMDb uploads.",
    },
  ];
  return (
    <main className="mx-auto w-full min-w-0 max-w-xl flex-1 space-y-5 px-4 py-6">
      <h1 className="text-2xl font-semibold tracking-tight">Manage</h1>
      <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
        {rows.map((r) => (
          <li key={r.href}>
            <Link href={r.href} className="flex items-center gap-3 px-4 py-3 hover:bg-stone-50 dark:hover:bg-stone-800">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{r.title}</span>
                  {r.badge && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">{r.badge}</span>}
                </span>
                <span className="block text-sm text-stone-600 dark:text-stone-400">{r.about}</span>
              </span>
              <span aria-hidden className="text-stone-400">›</span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
