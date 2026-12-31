import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from ".";
import { tvEpisodes, tvSeasons, tvShows, tvWatches } from "./schema";
import { getTvSeason, getTvShow, searchTv, tmdbEnabled } from "@/lib/tmdb";

const SHOW_MAX_AGE_DAYS = 7;
/** Episode lists for seasons still airing change (new episodes, titles); finished ones rarely do. */
const SEASON_MAX_AGE_DAYS = 3;

/** Fetches a show (details and its list of seasons) from TMDB if it's new or a week old. */
export async function ensureShow(tmdbTvId: number) {
  const [have] = await db.select({ at: tvShows.fetchedAt }).from(tvShows).where(eq(tvShows.tmdbTvId, tmdbTvId));
  if (have && Date.now() - have.at.getTime() < SHOW_MAX_AGE_DAYS * 864e5) return;
  if (!tmdbEnabled()) return;
  try {
    const s = await getTvShow(tmdbTvId);
    const values = {
      name: s.name, originalName: s.originalName, firstAirDate: s.firstAirDate, lastAirDate: s.lastAirDate, status: s.status,
      numberOfSeasons: s.numberOfSeasons, numberOfEpisodes: s.numberOfEpisodes, genres: s.genres, networks: s.networks,
      creators: s.creators, posterPath: s.posterPath, overview: s.overview, voteAverage: s.voteAverage, fetchedAt: new Date(),
    };
    await db.transaction(async (tx) => {
      await tx.insert(tvShows).values({ tmdbTvId, ...values }).onConflictDoUpdate({ target: tvShows.tmdbTvId, set: values });
      if (s.seasons.length) {
        await tx.insert(tvSeasons)
          .values(s.seasons.map((se) => ({ tmdbTvId, seasonNumber: se.seasonNumber, name: se.name, airDate: se.airDate, episodeCount: se.episodeCount, posterPath: se.posterPath })))
          .onConflictDoUpdate({
            target: [tvSeasons.tmdbTvId, tvSeasons.seasonNumber],
            set: { name: sql`excluded.name`, airDate: sql`excluded.air_date`, episodeCount: sql`excluded.episode_count`, posterPath: sql`excluded.poster_path` },
          });
      }
    });
  } catch (e) {
    if (!have) throw e; // no copy to fall back on
    console.error("TMDB TV show refresh failed", tmdbTvId, (e as Error).message);
  }
}

/** Fetches a season's episodes if not yet fetched, or stale. */
export async function ensureSeason(tmdbTvId: number, seasonNumber: number) {
  const [se] = await db.select().from(tvSeasons).where(and(eq(tvSeasons.tmdbTvId, tmdbTvId), eq(tvSeasons.seasonNumber, seasonNumber)));
  if (!se) return;
  if (se.episodesFetchedAt && Date.now() - se.episodesFetchedAt.getTime() < SEASON_MAX_AGE_DAYS * 864e5) return;
  if (!tmdbEnabled()) return;
  try {
    const eps = await getTvSeason(tmdbTvId, seasonNumber);
    await db.transaction(async (tx) => {
      // One statement for the whole season (some run to hundreds of episodes).
      if (eps.length) {
        await tx.insert(tvEpisodes)
          .values(eps.map((e) => ({ tmdbTvId, seasonNumber, episodeNumber: e.episodeNumber, name: e.name, airDate: e.airDate, runtime: e.runtime, tmdbEpisodeId: e.tmdbEpisodeId })))
          .onConflictDoUpdate({
            target: [tvEpisodes.tmdbTvId, tvEpisodes.seasonNumber, tvEpisodes.episodeNumber],
            set: { name: sql`excluded.name`, airDate: sql`excluded.air_date`, runtime: sql`excluded.runtime`, tmdbEpisodeId: sql`excluded.tmdb_episode_id` },
          });
      }
      await tx.update(tvSeasons).set({ episodesFetchedAt: new Date(), episodeCount: eps.length })
        .where(and(eq(tvSeasons.tmdbTvId, tmdbTvId), eq(tvSeasons.seasonNumber, seasonNumber)));
    });
  } catch (e) {
    if (!se.episodesFetchedAt) throw e;
    console.error("TMDB TV season refresh failed", tmdbTvId, seasonNumber, (e as Error).message);
  }
}

/** times = dated watches (tv_watches); seen = marked seen with no date (tv_seen, e.g. from IMDb). */
export type EpisodeRow = { episodeNumber: number; name: string | null; airDate: string | null; runtime: number | null; times: number; lastWatched: string | null; seen: boolean };
export type SeasonRow = { seasonNumber: number; name: string | null; airDate: string | null; episodeCount: number; watched: number; episodes: EpisodeRow[] | null };
export type ShowPage = {
  show: typeof tvShows.$inferSelect;
  seasons: SeasonRow[];
  /** The next episode to watch: after the most recently watched one (by date logged), else the first. */
  next: { seasonNumber: number; episodeNumber: number; name: string | null } | null;
  lastFormatId: number | null;
  /** For a show with no watches yet: the format of your latest TV watch on any show (not cinema or disc). */
  lastTvFormatId: number | null;
  watchedEpisodes: number;
  totalEpisodes: number;
};

/**
 * A show with every season, your progress, and the next episode. Episode lists are fetched for the seasons
 * you've started plus the next one; `openSeason` fetches one more on demand.
 */
export async function showPage(tmdbTvId: number, openSeason?: number): Promise<ShowPage | null> {
  await ensureShow(tmdbTvId);
  const [show] = await db.select().from(tvShows).where(eq(tvShows.tmdbTvId, tmdbTvId));
  if (!show) return null;
  const seasons = await db.select().from(tvSeasons).where(eq(tvSeasons.tmdbTvId, tmdbTvId)).orderBy(asc(tvSeasons.seasonNumber));
  const watchedSeasons = new Set((await db.execute<{ s: number }>(sql`
    select distinct season_number as s from tv_watches where tmdb_tv_id = ${tmdbTvId}
    union select distinct season_number from tv_seen where tmdb_tv_id = ${tmdbTvId}`)).rows.map((r) => r.s));
  // Seasons worth having episodes for: started ones, the first regular season, the one after the latest started, and any asked for.
  const regular = seasons.filter((s) => s.seasonNumber > 0).map((s) => s.seasonNumber);
  const latest = Math.max(0, ...[...watchedSeasons]);
  const wanted = new Set<number>([...watchedSeasons, regular[0] ?? 1, regular.find((n) => n > latest) ?? -1, ...(openSeason !== undefined ? [openSeason] : [])]);
  await Promise.all([...wanted].filter((n) => seasons.some((s) => s.seasonNumber === n)).map((n) => ensureSeason(tmdbTvId, n)));

  const eps = await db.execute<{ season_number: number; episode_number: number; name: string | null; air_date: string | null; runtime: number | null; times: number; last_watched: string | null; seen: boolean }>(sql`
    select e.season_number, e.episode_number, e.name, e.air_date::text as air_date, e.runtime,
      count(w.id)::int as times, max(w.watched_on)::text as last_watched,
      exists (select 1 from tv_seen s where s.tmdb_tv_id = e.tmdb_tv_id and s.season_number = e.season_number and s.episode_number = e.episode_number) as seen
    from tv_episodes e left join tv_watches w on w.tmdb_tv_id = e.tmdb_tv_id and w.season_number = e.season_number and w.episode_number = e.episode_number
    where e.tmdb_tv_id = ${tmdbTvId}
    group by e.tmdb_tv_id, e.season_number, e.episode_number, e.name, e.air_date, e.runtime order by 1, 2`);
  const fetched = new Map<number, EpisodeRow[]>();
  for (const e of eps.rows) {
    const list = fetched.get(e.season_number) ?? [];
    list.push({ episodeNumber: e.episode_number, name: e.name, airDate: e.air_date, runtime: e.runtime, times: e.times, lastWatched: e.last_watched, seen: e.seen });
    fetched.set(e.season_number, list);
  }
  // Episodes watched or marked seen, each once.
  const counts = new Map((await db.execute<{ s: number; n: number }>(sql`
    select season_number as s, count(distinct episode_number)::int as n from (
      select season_number, episode_number from tv_watches where tmdb_tv_id = ${tmdbTvId}
      union select season_number, episode_number from tv_seen where tmdb_tv_id = ${tmdbTvId}) x group by 1`)).rows.map((r) => [r.s, r.n]));
  const rows: SeasonRow[] = seasons.map((s) => ({
    seasonNumber: s.seasonNumber, name: s.name, airDate: s.airDate, episodeCount: s.episodeCount ?? fetched.get(s.seasonNumber)?.length ?? 0,
    watched: counts.get(s.seasonNumber) ?? 0, episodes: fetched.get(s.seasonNumber) ?? null,
  }));

  // Next episode: the one after your most recently logged; when that ends a season, the next season's first.
  const [last] = (await db.execute<{ season_number: number; episode_number: number; format_id: number }>(sql`
    select season_number, episode_number, format_id from tv_watches where tmdb_tv_id = ${tmdbTvId}
    order by watched_on desc, created_at desc, season_number desc, episode_number desc limit 1`)).rows;
  const ordered = rows.filter((s) => s.seasonNumber > 0).flatMap((s) => (s.episodes ?? []).map((e) => ({ seasonNumber: s.seasonNumber, ...e })));
  let next: ShowPage["next"] = null;
  if (ordered.length) {
    const i = last ? ordered.findIndex((e) => e.seasonNumber === last.season_number && e.episodeNumber === last.episode_number) : -1;
    // No dated watches yet: the first episode not already seen (so a show seen up to S2 offers S3 E1).
    const candidate = last ? (i >= 0 ? ordered[i + 1] : undefined) : ordered.find((e) => !e.seen && e.times === 0);
    if (candidate) next = { seasonNumber: candidate.seasonNumber, episodeNumber: candidate.episodeNumber, name: candidate.name };
  }
  const totalEpisodes = rows.filter((s) => s.seasonNumber > 0).reduce((a, s) => a + s.episodeCount, 0);
  const watchedEpisodes = rows.filter((s) => s.seasonNumber > 0).reduce((a, s) => a + s.watched, 0);
  // A show not started yet: the format of your latest TV watch on any show (never cinema or a disc), so the
  // form doesn't inherit whatever film you logged last.
  const lastTvFormatId = last ? null : ((await db.execute<{ format_id: number }>(sql`
    select w.format_id from tv_watches w join viewing_formats f on f.id = w.format_id
    where f.kind not in ('cinema', 'disc') order by w.watched_on desc, w.created_at desc limit 1`)).rows[0]?.format_id ?? null);
  return { show, seasons: rows, next, lastFormatId: last?.format_id ?? null, lastTvFormatId, watchedEpisodes, totalEpisodes };
}

/** Logs episodes of a show (one row each). For a whole season, pass all its episode numbers. */
export async function logEpisodes(o: { tmdbTvId: number; seasonNumber: number; episodes: number[]; watchedOn: string; formatId: number; fromMemory: boolean }) {
  if (!o.episodes.length) return 0;
  await db.insert(tvWatches).values(o.episodes.map((episodeNumber) => ({
    tmdbTvId: o.tmdbTvId, seasonNumber: o.seasonNumber, episodeNumber, watchedOn: o.watchedOn, formatId: o.formatId, fromMemory: o.fromMemory,
  })));
  return o.episodes.length;
}

/** Shows you're watching: most recently watched first (by watch date: an import adds old watches today), with progress. */
export async function recentShows(limit = 12) {
  const r = await db.execute<{
    tmdb_tv_id: number; name: string; poster_path: string | null; last_watched: string; episodes_watched: number; total: number | null; status: string | null;
  }>(sql`
    select s.tmdb_tv_id, s.name, s.poster_path, max(w.watched_on)::text as last_watched,
      count(distinct (w.season_number, w.episode_number)) filter (where w.season_number > 0)::int as episodes_watched,
      s.number_of_episodes as total, s.status
    from tv_watches w join tv_shows s on s.tmdb_tv_id = w.tmdb_tv_id
    group by s.tmdb_tv_id order by max(w.watched_on) desc, max(w.created_at) desc limit ${limit}`);
  return r.rows;
}

export type ContinueShow = {
  tmdbTvId: number; name: string; posterPath: string | null; lastWatched: string;
  /** The format you last watched it in, for a one-tap "watched the next one". */
  formatId: number; format: string;
  /** The episode after your latest one (a season's end runs on to the next season); null when caught up or unknown. */
  next: { season: number; episode: number; name: string | null } | null;
};

/**
 * The front page's "Continue watching": shows watched in the last 90 days, latest first, with the next episode
 * that has aired. Only seasons SpineFind has fetched are known; a show whose next season isn't fetched yet gives
 * next = null (its page fetches it).
 */
export async function continueWatching(limit = 6): Promise<ContinueShow[]> {
  const r = await db.execute<{
    tmdb_tv_id: number; name: string; poster_path: string | null; watched_on: string; format_id: number; format: string;
    next_s: number | null; next_e: number | null; next_name: string | null;
  }>(sql`
    with last as (
      select distinct on (w.tmdb_tv_id) w.tmdb_tv_id, w.season_number, w.episode_number, w.format_id, w.watched_on
      from tv_watches w
      order by w.tmdb_tv_id, w.watched_on desc, w.created_at desc, w.season_number desc, w.episode_number desc
    ), recent as (
      select * from last where watched_on >= current_date - 90 order by watched_on desc limit ${limit}
    )
    select r.tmdb_tv_id, s.name, s.poster_path, r.watched_on::text, r.format_id, f.name as format,
      n.season_number as next_s, n.episode_number as next_e, n.name as next_name
    from recent r
    join tv_shows s on s.tmdb_tv_id = r.tmdb_tv_id
    join viewing_formats f on f.id = r.format_id
    left join lateral (
      select e.season_number, e.episode_number, e.name from tv_episodes e
      where e.tmdb_tv_id = r.tmdb_tv_id and e.season_number > 0
        and (e.season_number, e.episode_number) > (r.season_number, r.episode_number)
        and e.air_date <= current_date
      order by e.season_number, e.episode_number limit 1
    ) n on true
    order by r.watched_on desc, s.name`);
  return r.rows.map((x) => ({
    tmdbTvId: x.tmdb_tv_id, name: x.name, posterPath: x.poster_path, lastWatched: x.watched_on, formatId: x.format_id, format: x.format,
    next: x.next_s != null && x.next_e != null ? { season: x.next_s, episode: x.next_e, name: x.next_name } : null,
  }));
}

/** Logs one episode and returns the watch's id (for Undo). */
export async function logEpisode(o: { tmdbTvId: number; seasonNumber: number; episodeNumber: number; watchedOn: string; formatId: number }): Promise<string> {
  const [w] = await db.insert(tvWatches).values({ ...o, fromMemory: false }).returning({ id: tvWatches.id });
  return w.id;
}

/** One TV watch, for the "Logged … · Undo" line. */
export async function tvWatchSummary(id: string) {
  const r = await db.execute<{ show: string; season_number: number; episode_number: number; format: string }>(sql`
    select s.name as show, w.season_number, w.episode_number, f.name as format
    from tv_watches w join tv_shows s on s.tmdb_tv_id = w.tmdb_tv_id join viewing_formats f on f.id = w.format_id
    where w.id = ${id}`);
  return r.rows[0] ?? null;
}

export type ShowSuggestion = { tmdbTvId: number; name: string; year: number | null; posterPath: string | null; watched: number };

/** TV shows for the Log search: yours (by episodes watched) first, then TMDB's. */
export async function suggestShows(query: string): Promise<ShowSuggestion[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const [mine, tmdb] = await Promise.all([
    db.execute<{ tmdb_tv_id: number; name: string; first_air_date: string | null; poster_path: string | null; watched: number }>(sql`
      select s.tmdb_tv_id, s.name, s.first_air_date::text, s.poster_path,
        (select count(*) from tv_watches w where w.tmdb_tv_id = s.tmdb_tv_id)::int as watched
      from tv_shows s where s.name ilike ${`%${q}%`} order by watched desc, lower(s.name) limit 3`).then((r) => r.rows),
    tmdbEnabled() ? searchTv(q).catch(() => []) : Promise.resolve([]),
  ]);
  const out: ShowSuggestion[] = mine.map((m) => ({
    tmdbTvId: m.tmdb_tv_id, name: m.name, year: m.first_air_date ? Number(m.first_air_date.slice(0, 4)) : null, posterPath: m.poster_path, watched: m.watched,
  }));
  for (const t of tmdb) {
    if (out.length >= 3) break;
    if (!out.some((o) => o.tmdbTvId === t.tmdbTvId) && t.voteCount > 0) out.push({ tmdbTvId: t.tmdbTvId, name: t.name, year: t.year, posterPath: t.posterPath, watched: 0 });
  }
  return out;
}

/** Shows seen (e.g. from IMDb) without any dated watches yet: most episodes first. */
export async function seenShows() {
  const r = await db.execute<{ tmdb_tv_id: number; name: string; poster_path: string | null; seen: number; total: number | null }>(sql`
    select s.tmdb_tv_id, s.name, s.poster_path, count(*) filter (where t.season_number > 0)::int as seen, s.number_of_episodes as total
    from tv_seen t join tv_shows s on s.tmdb_tv_id = t.tmdb_tv_id
    where not exists (select 1 from tv_watches w where w.tmdb_tv_id = t.tmdb_tv_id)
    group by s.tmdb_tv_id order by lower(s.name)`);
  return r.rows;
}

export type TvLogRow = { id: string; tmdbTvId: number; show: string; season: number; episode: number; episodeName: string | null; watchedOn: string; format: string; formatId: number; fromMemory: boolean; nth: number };
export const TV_LOG_PAGE = 100;

/** The TV watch log, newest first, with rewatch numbering per episode. */
export async function tvLog(page = 1): Promise<{ rows: TvLogRow[]; total: number }> {
  const r = await db.execute<{
    id: string; tmdb_tv_id: number; show: string; season_number: number; episode_number: number; episode_name: string | null;
    watched_on: string; format: string; format_id: number; from_memory: boolean; nth: number; total: number;
  }>(sql`
    with log as (
      select w.*, row_number() over (partition by w.tmdb_tv_id, w.season_number, w.episode_number order by w.watched_on, w.created_at)::int as nth
      from tv_watches w)
    select l.id, l.tmdb_tv_id, s.name as show, l.season_number, l.episode_number, e.name as episode_name, l.watched_on::text as watched_on,
      f.name as format, l.format_id, l.from_memory, l.nth, count(*) over ()::int as total
    from log l join tv_shows s on s.tmdb_tv_id = l.tmdb_tv_id join viewing_formats f on f.id = l.format_id
    left join tv_episodes e on e.tmdb_tv_id = l.tmdb_tv_id and e.season_number = l.season_number and e.episode_number = l.episode_number
    order by l.watched_on desc, l.created_at desc, l.season_number desc, l.episode_number desc
    limit ${TV_LOG_PAGE} offset ${(Math.max(1, page) - 1) * TV_LOG_PAGE}`);
  return {
    total: r.rows[0]?.total ?? 0,
    rows: r.rows.map((x) => ({ id: x.id, tmdbTvId: x.tmdb_tv_id, show: x.show, season: x.season_number, episode: x.episode_number, episodeName: x.episode_name, watchedOn: x.watched_on, format: x.format, formatId: x.format_id, fromMemory: x.from_memory, nth: x.nth })),
  };
}

export async function deleteTvWatch(id: string) {
  await db.delete(tvWatches).where(eq(tvWatches.id, id));
}

/** Changes where TV watches happened (one, or several fixed together). Returns how many changed. */
export async function changeTvWatchFormat(ids: string[], formatId: number): Promise<number> {
  const r = await db.execute(sql`
    update tv_watches set format_id = ${formatId}
    where id = any(${sql.param(ids)}::uuid[]) and format_id <> ${formatId}`);
  return r.rowCount ?? 0;
}
