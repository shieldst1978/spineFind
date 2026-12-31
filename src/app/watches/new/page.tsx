import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";
import { LogWatchForm } from "@/components/log-watch-form";
import { WatchTabs } from "@/components/watch-tabs";
import { getWatch, listViewingFormats } from "@/db/queries";
import { continueWatching, tvWatchSummary, type ContinueShow } from "@/db/tv";
import { UUID } from "@/lib/form-values";
import { logNextFromLog, undoTvFromLog } from "@/app/tv/actions";
import { undoFilmFromLog } from "@/app/watches/actions";

export const metadata: Metadata = { title: "Log · SpineFind" };

const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The front page: log what you've just watched. Shows you're watching come first with a one-tap
 * "watched the next episode"; below, the film form, whose title box also finds TV shows.
 */
export default async function LogPage({ searchParams }: PageProps<"/watches/new">) {
  // Render per request: the format list lives in the database, which must not
  // be read at build time.
  await connection();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const tvLogged = UUID.test(one(sp.tv)) ? one(sp.tv) : "";
  const filmLogged = UUID.test(one(sp.film)) ? one(sp.film) : "";
  const [formats, shows, logged, film] = await Promise.all([
    listViewingFormats(), continueWatching(),
    tvLogged ? tvWatchSummary(tvLogged) : null, filmLogged ? getWatch(filmLogged) : null,
  ]);
  // From Pick: ?title=&year=&tmdb=&service= pre-fills the film and, if it matches one of your formats, where.
  const tmdb = Number(one(sp.tmdb));
  const service = fold(one(sp.service));
  const initial = one(sp.title) && Number.isInteger(tmdb) && tmdb > 0
    ? {
        title: one(sp.title).slice(0, 200),
        year: /^\d{4}$/.test(one(sp.year)) ? Number(one(sp.year)) : null,
        tmdbId: tmdb,
        formatId: service ? formats.find((f) => f.kind !== "disc" && (fold(f.name) === service || service.startsWith(fold(f.name))))?.id : undefined,
      }
    : undefined;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  return (
    <main className="mx-auto w-full max-w-xl flex-1 space-y-6 px-4 py-6">
      <div><WatchTabs active="film-log" /></div>
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Log</h1>
      </header>

      {logged && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
          <span>Logged {logged.show} S{logged.season_number} E{logged.episode_number} on {logged.format}.</span>
          <form action={undoTvFromLog.bind(null, tvLogged)}>
            <button type="submit" className="shrink-0 underline">Undo</button>
          </form>
        </div>
      )}
      {film && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
          <span>Logged <Link href={`/watches/${film.id}`} className="font-medium underline-offset-2 hover:underline">{film.title}</Link> on {film.format}.{one(sp.wl) && " Taken off your watchlist."}</span>
          <form action={undoFilmFromLog.bind(null, film.id, one(sp.wl).slice(0, 60))}>
            <button type="submit" className="shrink-0 underline">Undo</button>
          </form>
        </div>
      )}
      {one(sp.undone) && <p role="status" className="rounded-lg bg-stone-100 px-3 py-2 text-sm dark:bg-stone-800">{one(sp.undone) === "tv" ? "Removed that episode." : "Removed that watch."}</p>}

      {shows.length > 0 && (
        <section className="space-y-2" aria-labelledby="continue">
          <div className="flex items-baseline justify-between">
            <h2 id="continue" className="font-medium">Continue watching</h2>
            <Link href="/tv" className="text-sm text-stone-600 underline dark:text-stone-400">All TV</Link>
          </div>
          <ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
            {shows.map((s) => <ContinueRow key={s.tmdbTvId} s={s} />)}
          </ul>
        </section>
      )}

      <section className="space-y-3" aria-labelledby="film">
        <h2 id="film" className="sr-only">Log a film</h2>
        <LogWatchForm formats={formats} today={today} initial={initial} withTv />
      </section>
    </main>
  );
}

function ContinueRow({ s }: { s: ContinueShow }) {
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <Link href={`/tv/${s.tmdbTvId}`} className="flex min-w-0 flex-1 items-center gap-3">
        {s.posterPath ? (
          <Image src={`https://image.tmdb.org/t/p/w92${s.posterPath}`} alt="" width={32} height={48} className="h-12 w-8 shrink-0 rounded-sm object-cover" />
        ) : <span className="h-12 w-8 shrink-0 rounded-sm bg-stone-200 dark:bg-stone-700" />}
        <span className="min-w-0">
          <span className="block break-words text-sm font-medium">{s.name}</span>
          <span className="block truncate text-xs text-stone-500">
            {s.next ? <>Next: S{s.next.season} E{s.next.episode}{s.next.name && ` · ${s.next.name}`}</> : "Up to date · open the show"}
          </span>
        </span>
      </Link>
      {s.next && (
        <form action={logNextFromLog.bind(null, s.tmdbTvId, s.next.season, s.next.episode, s.formatId)}>
          <button type="submit" aria-label={`Watched ${s.name} S${s.next.season} E${s.next.episode} today on ${s.format}`}
            className="shrink-0 rounded-lg bg-stone-900 px-3 py-2 text-sm font-medium leading-tight text-white dark:bg-stone-100 dark:text-stone-900">
            Watched<span className="block text-[10px] font-normal opacity-75">{s.format}</span>
          </button>
        </form>
      )}
    </li>
  );
}
