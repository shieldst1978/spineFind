import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from ".";

export type Kind = "disc" | "streaming" | "cinema" | "tv" | "download" | "other";

/** A person in a Stats list: films (each once), their logged watches, and (every-film view) how many were never logged. */
export type PersonCount = { id: number; name: string; films: number; watches: number; never?: number };

export type WatchStats = {
  totals: {
    watches: number; films: number; rewatches: number; disc: number; first: string | null; last: string | null;
    medianAge: number | null; avgReleaseYear: number | null; fromMemory: number;
    /** Every film seen in any way (logged, IMDb, marked seen), and how many of those were never logged. */
    seenFilms: number; seenNeverLogged: number;
  };
  /** Every year in the log (not just the selected one), split by kind of format. */
  perYear: { year: number; kind: Kind; n: number }[];
  decades: { decade: number; watches: number; owned: number }[];
  /** films; watches = logged watches of them; never = films seen but never logged (every-film view only). */
  directors: PersonCount[];
  actors: PersonCount[];
  /** Women in the cast (TMDB gender); actors above are everyone else. */
  actresses: PersonCount[];
  /** Films in each genre (each film once), with their logged watches. */
  genres: { name: string; films: number; watches: number; never?: number }[];
  rewatched: { title: string; year: number | null; times: number }[];
  shelf: { films: number; watched: number };
};

const TOP = 10;

/** What Stats counts: logged watches (with dates), or every film seen in any way (no dates, so all time). */
export type Basis = "log" | "seen";

/**
 * Everything on the Stats page. "log": the whole log or one year of it. "seen": every film seen once
 * (logged, IMDb history, marked seen) for decades, people and genres; per-year, rewatch and format
 * figures stay on the log. Films are counted by film_key.
 */
export async function watchStats(year?: number, basis: Basis = "log"): Promise<WatchStats> {
  const seen = basis === "seen";
  const inYear: SQL = year && !seen ? sql`extract(year from w.watched_on)::int = ${year}` : sql`true`;
  const run = <T>(q: SQL) => db.execute<T & Record<string, unknown>>(q).then((r) => r.rows as T[]);
  // Every film seen, once each, with how many logged watches it has.
  const seenFilms = sql`(select film_key, tmdb_id, release_year, genres, times_watched from assistant_films where watched)`;

  const people = (who: SQL) => seen
    ? run<WatchStats["actors"][number]>(sql`
        select p.tmdb_person_id as id, p.name, count(distinct s.film_key)::int as films, coalesce(sum(s.times_watched), 0)::int as watches,
          count(distinct s.film_key) filter (where s.times_watched = 0)::int as never
        from ${seenFilms} s join film_credits c on c.tmdb_id = s.tmdb_id join people p on p.tmdb_person_id = c.person_id
        where ${who} group by p.tmdb_person_id, p.name order by films desc, watches desc, p.name limit ${TOP}`)
    : run<WatchStats["actors"][number]>(sql`
        select p.tmdb_person_id as id, p.name, count(distinct w.tmdb_id)::int as films, count(*)::int as watches
        from watches w join film_credits c on c.tmdb_id = w.tmdb_id join people p on p.tmdb_person_id = c.person_id
        where ${inYear} and ${who} group by p.tmdb_person_id, p.name order by films desc, watches desc, p.name limit ${TOP}`);
  const castTop = (women: boolean) => people(sql`c.role = 'cast' and ${women ? sql`p.gender = 1` : sql`coalesce(p.gender, 0) <> 1`}`);

  const [totals, perYear, decades, directors, actors, actresses, genres, rewatched, shelf] = await Promise.all([
    // Rewatch = any watch after a film's first, numbered over the whole log.
    run<WatchStats["totals"]>(sql`
      with numbered as (
        select w.*, f.kind, row_number() over (partition by w.film_key order by w.watched_on, w.created_at) as nth
        from watches w join viewing_formats f on f.id = w.format_id)
      select count(*)::int as watches, count(distinct w.film_key)::int as films,
        count(*) filter (where w.nth > 1)::int as rewatches, count(*) filter (where w.kind = 'disc')::int as disc,
        min(w.watched_on)::text as first, max(w.watched_on)::text as last,
        percentile_cont(0.5) within group (order by extract(year from w.watched_on) - w.release_year)::int as "medianAge",
        round(avg(w.release_year))::int as "avgReleaseYear",
        count(*) filter (where w.format_from_memory)::int as "fromMemory",
        (select count(*) from assistant_films where watched)::int as "seenFilms",
        (select count(*) from assistant_films where seen_before_no_date)::int as "seenNeverLogged"
      from numbered w where ${inYear}`),
    run<WatchStats["perYear"][number]>(sql`
      select extract(year from w.watched_on)::int as year, f.kind::text as kind, count(*)::int as n
      from watches w join viewing_formats f on f.id = w.format_id group by 1, 2 order by 1 desc`),
    run<WatchStats["decades"][number]>(sql`
      with wd as (${seen
        ? sql`select s.release_year / 10 * 10 as decade, count(*)::int as n from ${seenFilms} s where s.release_year is not null group by 1`
        : sql`select w.release_year / 10 * 10 as decade, count(*)::int as n from watches w where w.release_year is not null and ${inYear} group by 1`}),
           od as (select i.release_year / 10 * 10 as decade, count(*)::int as n from items i join products p on p.id = i.product_id
                  where i.item_type = 'film' and p.location <> 'gone' and i.release_year is not null group by 1)
      select coalesce(wd.decade, od.decade) as decade, coalesce(wd.n, 0) as watches, coalesce(od.n, 0) as owned
      from wd full join od on od.decade = wd.decade order by 1`),
    people(sql`c.job = 'Director'`),
    castTop(false),
    castTop(true),

    // Genres: films (each once) and their logged watches; films in the log, or every film seen.
    run<WatchStats["genres"][number]>(seen
      ? sql`select g as name, count(*)::int as films, coalesce(sum(s.times_watched), 0)::int as watches,
          count(*) filter (where s.times_watched = 0)::int as never
          from ${seenFilms} s, unnest(s.genres) g group by g order by films desc limit 12`
      : sql`select g as name, count(distinct w.film_key)::int as films, count(*)::int as watches
          from watches w join films f on f.tmdb_id = w.tmdb_id, unnest(f.genres) g
          where ${inYear} group by g order by films desc limit 12`),
    run<WatchStats["rewatched"][number]>(sql`
      select (array_agg(w.title order by w.watched_on desc))[1] as title, max(w.release_year) as year, count(*)::int as times
      from watches w where ${inYear} group by w.film_key having count(*) > 1 order by times desc, max(w.watched_on) desc limit ${TOP}`),
    run<WatchStats["shelf"]>(sql`
      select count(*)::int as films, count(*) filter (where s.watched)::int as watched
      from items i join products p on p.id = i.product_id join item_watch_status s on s.item_id = i.id
      where i.item_type = 'film' and p.location = 'shelf'`),
  ]);

  return { totals: totals[0], perYear, decades, directors, actors, actresses, genres, rewatched, shelf: shelf[0] };
}

export type PersonRole = {
  role: "Actor" | "Actress" | "Director";
  films: number; watches: number; never?: number;
  /** Position in the full list behind the Stats top 10 (by films), how many share it, and how many are in that list. */
  rank: number; tied: number; of: number;
};
export type PersonFilm = {
  title: string; year: number | null; watches: number; lastWatched: string | null;
  /** Their part: the character played, or "Director". */
  part: string | null;
  /** Where to open it: your copy if you own one, else the latest logged watch. */
  href: string | null;
};
export type PersonLookup = {
  person: { id: number; name: string; roles: PersonRole[]; films: PersonFilm[] } | null;
  /** Other people matching the search, with their film counts. */
  others: { id: number; name: string; films: number }[];
};

/**
 * Stats for one person, by name (or TMDB person id when chosen from the matches), counted exactly as the
 * Directors / Actors / Actresses lists are: the same films (log for a year or all time, or every film seen),
 * top 10 billed cast, and their rank in the full list those top 10s are cut from.
 */
export async function personLookup(query: string, personId: number | undefined, year?: number, basis: Basis = "log"): Promise<PersonLookup> {
  const q = query.trim();
  if (!q && !personId) return { person: null, others: [] };
  const run = <T>(s: SQL) => db.execute<T & Record<string, unknown>>(s).then((r) => r.rows as T[]);
  // The films counted: one row each, with logged watches (in the year, for the log view).
  const base = basis === "seen"
    ? sql`select film_key, tmdb_id, title, release_year, times_watched as watches, last_watched from assistant_films where watched and tmdb_id is not null`
    : sql`select film_key, max(tmdb_id) as tmdb_id, (array_agg(title order by watched_on desc))[1] as title, max(release_year) as release_year,
            count(*)::int as watches, max(watched_on) as last_watched
          from watches w where tmdb_id is not null and ${year ? sql`extract(year from watched_on)::int = ${year}` : sql`true`} group by film_key`;
  const credited = sql`(c.role = 'cast' or c.job = 'Director')`;

  const matches = await run<{ id: number; name: string; gender: number | null; films: number }>(sql`
    with b as (${base})
    select p.tmdb_person_id as id, p.name, p.gender, count(distinct b.film_key) filter (where ${credited})::int as films
    from people p
    left join film_credits c on c.person_id = p.tmdb_person_id
    left join b on b.tmdb_id = c.tmdb_id
    where ${personId ? sql`p.tmdb_person_id = ${personId}` : sql`(p.name ilike ${`%${q}%`} or word_similarity(${q}, p.name) > 0.6)`}
    group by p.tmdb_person_id, p.name, p.gender
    order by (lower(p.name) = lower(${q})) desc, films desc, p.name limit 8`);
  const [chosen, ...others] = matches;
  if (!chosen) return { person: null, others: [] };

  const actress = chosen.gender === 1;
  // Each list the person can be in, with the same rule as the Stats lists.
  const lists: { role: PersonRole["role"]; cond: SQL }[] = [
    { role: actress ? "Actress" : "Actor", cond: actress ? sql`c.role = 'cast' and p.gender = 1` : sql`c.role = 'cast' and coalesce(p.gender, 0) <> 1` },
    { role: "Director", cond: sql`c.job = 'Director'` },
  ];
  const roles = (await Promise.all(lists.map(async ({ role, cond }) => {
    const [r] = await run<Omit<PersonRole, "role">>(sql`
      with b as (${base}),
      agg as (
        select c.person_id, count(distinct b.film_key)::int as films, coalesce(sum(b.watches), 0)::int as watches,
          count(distinct b.film_key) filter (where b.watches = 0)::int as never
        from b join film_credits c on c.tmdb_id = b.tmdb_id join people p on p.tmdb_person_id = c.person_id
        where ${cond} group by c.person_id),
      ranked as (
        select *, rank() over (order by films desc)::int as rank, count(*) over (partition by films)::int as tied, count(*) over ()::int as of
        from agg)
      select films, watches, never, rank, tied, of from ranked where person_id = ${chosen.id}`);
    if (!r) return null;
    const out: PersonRole = { role, films: r.films, watches: r.watches, rank: r.rank, tied: r.tied, of: r.of };
    if (basis === "seen") out.never = r.never;
    return out;
  }))).filter((r): r is PersonRole => r !== null);

  const films = await run<{ title: string; year: number | null; watches: number; last_watched: string | null; part: string | null; item_id: string | null; watch_id: string | null }>(sql`
    with b as (${base})
    select b.title, b.release_year as year, b.watches::int, b.last_watched::text as last_watched,
      string_agg(distinct case when c.job = 'Director' then 'Director' else c.character end, ' · ') as part,
      (select i.id from items i join products p on p.id = i.product_id
        where i.film_key = b.film_key and i.item_type = 'film' and p.location <> 'gone'
        order by array_position(array['shelf', 'plex', 'loft'], p.location::text) limit 1) as item_id,
      (select w.id from watches w where w.film_key = b.film_key order by w.watched_on desc, w.created_at desc limit 1) as watch_id
    from b join film_credits c on c.tmdb_id = b.tmdb_id
    where c.person_id = ${chosen.id} and ${credited}
    group by b.film_key, b.title, b.release_year, b.watches, b.last_watched
    order by b.release_year nulls last, b.title`);

  return {
    person: {
      id: chosen.id, name: chosen.name, roles,
      films: films.map((f) => ({
        title: f.title, year: f.year, watches: f.watches, lastWatched: f.last_watched, part: f.part,
        href: f.item_id ? `/item/${f.item_id}` : f.watch_id ? `/watches/${f.watch_id}` : null,
      })),
    },
    others: others.filter((o) => o.films > 0),
  };
}
