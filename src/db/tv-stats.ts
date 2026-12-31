import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from ".";
import type { Kind } from "./stats";

/** Episodes without a TMDB runtime count as this many minutes (as on the Value page). */
const EPISODE_MINUTES = 45;
const TOP = 10;

export type TvStats = {
  totals: {
    episodes: number; shows: number; minutes: number; days: number; rewatches: number; fromMemory: number;
    first: string | null; seasonsFinished: number; showsFinished: number;
    /** The day with most episodes. */
    binge: { day: string; n: number; shows: string } | null;
    /** Every show you've seen any of, logged or from IMDb (all time). */
    showsSeen: number;
  };
  perYear: { year: number; kind: Kind; n: number }[];
  shows: { id: number; name: string; episodes: number; minutes: number }[];
  genres: { name: string; shows: number; episodes: number }[];
  formats: { name: string; episodes: number; minutes: number }[];
  networks: { name: string; shows: number; episodes: number }[];
  creators: { name: string; shows: number; episodes: number }[];
  decades: { decade: number; shows: number; episodes: number }[];
  binges: { day: string; n: number; shows: string }[];
};

/** Stats for TV episodes in the log: all time or one year. */
export async function tvStats(year?: number): Promise<TvStats> {
  const inYear: SQL = year ? sql`extract(year from w.watched_on)::int = ${year}` : sql`true`;
  const run = <T>(q: SQL) => db.execute<T & Record<string, unknown>>(q).then((r) => r.rows as T[]);
  // Each logged episode with its show, format kind and minutes.
  const tw = sql`(
    select w.*, f.name as format, f.kind::text as kind, coalesce(e.runtime, ${EPISODE_MINUTES}) as minutes,
      row_number() over (partition by w.tmdb_tv_id, w.season_number, w.episode_number order by w.watched_on, w.created_at) as nth
    from tv_watches w join viewing_formats f on f.id = w.format_id
    left join tv_episodes e on e.tmdb_tv_id = w.tmdb_tv_id and e.season_number = w.season_number and e.episode_number = w.episode_number)`;
  const byShow = (what: SQL, name: string) => run<{ name: string; shows: number; episodes: number }>(sql`
    select x as name, count(distinct w.tmdb_tv_id)::int as shows, count(*)::int as episodes
    from ${tw} w join tv_shows s on s.tmdb_tv_id = w.tmdb_tv_id, unnest(${what}) x
    where ${inYear} and x <> '' group by x order by ${sql.raw(name)} desc, episodes desc, x limit ${TOP}`);
  const bingeRows = (limit: number) => run<{ day: string; n: number; shows: string }>(sql`
    select w.watched_on::text as day, count(*)::int as n, string_agg(distinct s.name, ', ') as shows
    from ${tw} w join tv_shows s on s.tmdb_tv_id = w.tmdb_tv_id
    where ${inYear} and not w.from_memory group by w.watched_on order by n desc, w.watched_on desc limit ${limit}`);

  const [totals, finished, perYear, shows, genres, formats, networks, creators, decades, binges] = await Promise.all([
    run<Omit<TvStats["totals"], "binge" | "seasonsFinished" | "showsFinished">>(sql`
      select count(*)::int as episodes, count(distinct w.tmdb_tv_id)::int as shows, coalesce(sum(w.minutes), 0)::int as minutes,
        count(distinct w.watched_on)::int as days, count(*) filter (where w.nth > 1)::int as rewatches,
        count(*) filter (where w.from_memory)::int as "fromMemory", min(w.watched_on)::text as first,
        (select count(distinct tmdb_tv_id) from (select tmdb_tv_id from tv_watches union select tmdb_tv_id from tv_seen) a)::int as "showsSeen"
      from ${tw} w where ${inYear}`),
    // A season is finished when every aired episode is logged; it counts in the year its last one was.
    // A show is finished when it has ended and every season is.
    run<{ seasons: number; shows: number }>(sql`
      with aired as (
        select tmdb_tv_id, season_number, count(*) as n from tv_episodes
        where season_number > 0 and air_date <= current_date group by 1, 2),
      mine as (
        select tmdb_tv_id, season_number, count(distinct episode_number) as n, max(watched_on) as last
        from tv_watches where season_number > 0 group by 1, 2),
      done as (
        select a.tmdb_tv_id, a.season_number, m.last from aired a join mine m using (tmdb_tv_id, season_number) where m.n >= a.n),
      shows_done as (
        select d.tmdb_tv_id, max(d.last) as last from done d join tv_shows s on s.tmdb_tv_id = d.tmdb_tv_id
        where s.status in ('Ended', 'Canceled') group by d.tmdb_tv_id
        having count(*) = (select count(*) from aired a where a.tmdb_tv_id = d.tmdb_tv_id))
      select (select count(*) from done w where ${year ? sql`extract(year from w.last)::int = ${year}` : sql`true`})::int as seasons,
        (select count(*) from shows_done w where ${year ? sql`extract(year from w.last)::int = ${year}` : sql`true`})::int as shows`),
    run<TvStats["perYear"][number]>(sql`
      select extract(year from w.watched_on)::int as year, f.kind::text as kind, count(*)::int as n
      from tv_watches w join viewing_formats f on f.id = w.format_id group by 1, 2 order by 1 desc`),
    run<TvStats["shows"][number]>(sql`
      select s.tmdb_tv_id as id, s.name, count(*)::int as episodes, sum(w.minutes)::int as minutes
      from ${tw} w join tv_shows s on s.tmdb_tv_id = w.tmdb_tv_id
      where ${inYear} group by s.tmdb_tv_id, s.name order by episodes desc, s.name limit ${TOP}`),
    byShow(sql`s.genres`, "episodes"),
    run<TvStats["formats"][number]>(sql`
      select w.format as name, count(*)::int as episodes, sum(w.minutes)::int as minutes
      from ${tw} w where ${inYear} group by w.format order by episodes desc limit ${TOP}`),
    byShow(sql`s.networks`, "episodes"),
    byShow(sql`s.creators`, "shows"),
    run<TvStats["decades"][number]>(sql`
      select extract(year from s.first_air_date)::int / 10 * 10 as decade, count(distinct w.tmdb_tv_id)::int as shows, count(*)::int as episodes
      from ${tw} w join tv_shows s on s.tmdb_tv_id = w.tmdb_tv_id
      where ${inYear} and s.first_air_date is not null group by 1 order by 1`),
    bingeRows(5),
  ]);

  return {
    totals: { ...totals[0], seasonsFinished: finished[0].seasons, showsFinished: finished[0].shows, binge: binges[0] ?? null },
    perYear, shows, genres, formats, networks, creators, decades, binges,
  };
}
