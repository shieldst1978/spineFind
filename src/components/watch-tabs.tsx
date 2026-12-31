import Link from "next/link";
import { Backdrop } from "./backdrop";

type Key = "film-log" | "tv-log" | "films" | "tv" | "watchlist";

/** Three groups; Log and History each have a second row. */
const GROUPS: { label: string; href: string; subs: { key: Key; href: string; label: string }[] }[] = [
  { label: "Log", href: "/watches/new", subs: [
    { key: "film-log", href: "/watches/new", label: "Quick log" },
    { key: "tv-log", href: "/tv", label: "TV shows" },
  ] },
  { label: "History", href: "/watches", subs: [
    { key: "films", href: "/watches", label: "Films" },
    { key: "tv", href: "/watches/tv", label: "TV" },
  ] },
  { label: "Watchlist", href: "/watchlist", subs: [{ key: "watchlist", href: "/watchlist", label: "Watchlist" }] },
];

/** The Watches section's navigation: Log · History · Watchlist, with a sub-row for the active group. Brings the cinema backdrop. */
export function WatchTabs({ active }: { active: Key }) {
  const group = GROUPS.find((g) => g.subs.some((s) => s.key === active))!;
  return (
    <>
    <Backdrop set="watches" />
    <nav className="space-y-2" aria-label="Watches">
      <div className="flex gap-1">
        {GROUPS.map((g) => (
          <Link key={g.label} href={g.href} aria-current={g === group ? "true" : undefined}
            className={`rounded-md px-3 py-1.5 text-sm ${g === group ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-400 dark:hover:bg-stone-800"}`}>
            {g.label}
          </Link>
        ))}
      </div>
      {group.subs.length > 1 && (
        <div className="flex gap-4 border-b border-stone-200 text-sm dark:border-stone-800">
          {group.subs.map((s) => (
            <Link key={s.key} href={s.href} aria-current={active === s.key ? "page" : undefined}
              className={`-mb-px border-b-2 px-1 pb-1.5 ${active === s.key ? "border-stone-900 font-medium dark:border-stone-100" : "border-transparent text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-100"}`}>
              {s.label}
            </Link>
          ))}
        </div>
      )}
    </nav>
    </>
  );
}
