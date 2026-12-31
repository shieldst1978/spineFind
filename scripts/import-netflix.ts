/**
 * Imports the TV episodes in a Netflix viewing-history CSV (Account → Profile → Viewing activity → Download all:
 * columns Title, Date in US m/d/yy) as dated TV watches on the Netflix format.
 *
 *   DATABASE_URL=… TMDB_READ_TOKEN=… npx tsx --conditions=react-server scripts/import-netflix.ts --cloud <file.csv> [--dry-run] [--production] [--include-kids]
 *
 * Netflix titles are "Show: Season 2: Episode name" (or "Show: Limited Series: …", "Show: Episode name"). Each show
 * is found on TMDB and each episode matched by name within its season (by number for "Episode 4"). Skipped: episodes
 * already logged within a day of the same date, repeats in the file, and shows TMDB files under Kids (others in the
 * house watching on the same profile) unless --include-kids. With --films, films not in the film log within two days
 * of the Netflix date go to Review → From Netflix, with their likely TMDB films, for you to say yes or no to.
 * A report of every decision goes to reports/netflix-import.txt.
 */
import fs from "node:fs";
import { sql } from "drizzle-orm";
import { createDb } from "../src/db/client";
import { importCandidates } from "../src/db/schema";
import { getTvSeason, getTvShow, searchMovies, searchTv, type TvShowFull } from "../src/lib/tmdb";
import { matchFilm } from "../src/lib/tmdb-match";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const file = args.find((a) => !a.startsWith("--"));

type Row = { title: string; date: string };
type Ep = { row: Row; show: string; season: number | null; name: string; alternatives?: { show: string; name: string }[] };
type Match = { tmdbTvId: number; show: string; seasonNumber: number; episodeNumber: number; episodeName: string | null };

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]/g, "");

function readCsv(path: string): Row[] {
  return fs.readFileSync(path, "utf8").split(/\r?\n/).slice(1).flatMap((l) => {
    const m = l.match(/^"(.*)","(\d{1,2})\/(\d{1,2})\/(\d{2})"$/);
    if (!m) return [];
    return [{ title: m[1].replace(/""/g, '"').trim(), date: `20${m[4]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` }];
  });
}

/** Splits a title into show, season and episode name, or null for a film (or anything else unrecognised). */
function parse(row: Row, prefixCount: Map<string, number>): Ep | null {
  const t = row.title;
  let m = t.match(/^(.+?): (?:Season|Series|Vol\.|Volume) (\d+)(?: - [^:]+)?: (.+)$/);
  if (m) return { row, show: m[1], season: Number(m[2]), name: m[3] };
  m = t.match(/^(.+?): Limited Series: (.+)$/);
  if (m) return { row, show: m[1], season: 1, name: m[2] };
  m = t.match(/^(.+?): (.+?) (\d+): (.+)$/); // "Stranger Things: Stranger Things 5: Chapter One"
  if (m && norm(m[1]) === norm(m[2])) return { row, show: m[1], season: Number(m[3]), name: m[4] };
  if (!t.includes(": ")) return null;
  // No season: the show is a prefix shared with other rows; "Star Trek: Voyager: Caretaker" tries the longest first.
  const parts = t.split(": ");
  const options: { show: string; name: string }[] = [];
  for (let k = parts.length - 1; k >= 1; k--) {
    const show = parts.slice(0, k).join(": ");
    if ((prefixCount.get(show) ?? 0) >= 2) options.push({ show, name: parts.slice(k).join(": ") });
  }
  if (!options.length) return null;
  return { row, show: options[0].show, season: null, name: options[0].name, alternatives: options.slice(1) };
}

async function main() {
  if (!file) throw new Error("Give the Netflix CSV file.");
  if (!process.env.TMDB_READ_TOKEN) throw new Error("TMDB_READ_TOKEN is not set");
  const { kind, db, migrate, client } = createDb();
  if (kind !== "postgres" || !flags.has("--cloud")) throw new Error("Run against a hosted database with DATABASE_URL set and --cloud.");
  const host = new URL(process.env.DATABASE_URL!).hostname;
  if (process.env.NEON_PROD_DATABASE_URL && new URL(process.env.NEON_PROD_DATABASE_URL).hostname === host && !flags.has("--production")) {
    throw new Error(`DATABASE_URL is the production database (${host}). Add --production to really run against it.`);
  }
  const dryRun = flags.has("--dry-run");
  console.log(`${dryRun ? "Dry run (nothing saved) against" : "Importing into"} ${host}`);
  if (!dryRun) await migrate("./drizzle");

  const rows = readCsv(file);
  const prefixCount = new Map<string, number>();
  for (const r of rows) {
    const parts = r.title.split(": ");
    for (let k = 1; k < parts.length; k++) prefixCount.set(parts.slice(0, k).join(": "), (prefixCount.get(parts.slice(0, k).join(": ")) ?? 0) + 1);
  }
  const parsed = rows.map((r) => ({ r, ep: parse(r, prefixCount) }));
  const eps = parsed.flatMap((p) => (p.ep ? [p.ep] : []));
  /** Films: rows that aren't episodes, and "episodes" with no season that matched nothing (Luther: The Fallen Sun). */
  const filmRows = parsed.filter((p) => !p.ep).map((p) => p.r);
  /** Of those, the ones that looked like episodes: queued only if TMDB has a film of exactly that title. */
  const tvFilmRows = new Set<Row>();
  console.log(`${rows.length} rows: ${eps.length} look like TV episodes`);

  // Shows: TMDB search per name (name match first, else the most-voted result), with every season's episodes.
  const shows = new Map<string, (TvShowFull & { episodes: Map<number, { episodeNumber: number; name: string | null }[]> }) | null>();
  const resolve = async (name: string) => {
    if (shows.has(name)) return shows.get(name)!;
    const results = await searchTv(name.replace(/\s*\(BBC\)$/, ""));
    const pick = results.find((r) => norm(r.name) === norm(name)) ?? [...results].sort((a, b) => b.voteCount - a.voteCount)[0];
    if (!pick) { shows.set(name, null); return null; }
    const full = await getTvShow(pick.tmdbTvId);
    const episodes = new Map<number, { episodeNumber: number; name: string | null }[]>();
    for (const s of full.seasons) episodes.set(s.seasonNumber, await getTvSeason(full.tmdbTvId, s.seasonNumber));
    const value = { ...full, episodes };
    shows.set(name, value);
    return value;
  };

  /** "Scorpion: Part 2", "Scorpion (2)", "Scorpion, Part II" → base "scorpion", part 2. */
  const partKey = (name: string) => {
    const m = name.match(/^(.*?)[\s:,(-]*(?:parts? )?(\d+|i{1,3}|iv|v)\)?$/i);
    const roman: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5 };
    if (m && m[1] && /part|\(/i.test(name)) return { base: norm(m[1]), part: /^\d+$/.test(m[2]) ? Number(m[2]) : roman[m[2].toLowerCase()] };
    const both = name.match(/^(.*?)[\s:,-]*parts? 1 (?:&|and) 2$/i);
    if (both) return { base: norm(both[1]), part: 0 };
    return { base: norm(name), part: null as number | null };
  };
  const close = (a: string, b: string) => {
    if (a.length < 6 || b.length < 6 || Math.abs(a.length - b.length) > 2) return false;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length] <= 2;
  };

  const find = (show: NonNullable<Awaited<ReturnType<typeof resolve>>>, ep: Ep): Match | null => {
    const seasons = [...show.episodes.keys()].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));
    const order = ep.season != null && show.episodes.has(ep.season) ? [ep.season, ...seasons.filter((s) => s !== ep.season)] : seasons;
    const want = norm(ep.name);
    const hit = (s: number, e: { episodeNumber: number; name: string | null }): Match =>
      ({ tmdbTvId: show.tmdbTvId, show: show.name, seasonNumber: s, episodeNumber: e.episodeNumber, episodeName: e.name });
    for (const s of order) for (const e of show.episodes.get(s)!) if (e.name && norm(e.name) === want) return hit(s, e);
    // "Episode 4", "Chapter 13" (House of Cards), "Part 2": by number in the season Netflix gave.
    const n = ep.name.match(/^(?:Episode|Chapter|Part) (\d+|[IVX]+)$/i);
    if (n && ep.season != null) {
      const num = /^\d+$/.test(n[1]) ? Number(n[1]) : romanToInt(n[1]);
      const e = show.episodes.get(ep.season)?.find((x) => x.episodeNumber === num);
      if (e && !/^chapter/i.test(ep.name)) return hit(ep.season, e);
    }
    // Two-parters: same base name and part number (or TMDB's single episode for Netflix's "Parts 1 & 2").
    const pk = partKey(ep.name);
    if (pk.part !== null) {
      for (const s of order) for (const e of show.episodes.get(s)!) {
        const k = partKey(e.name ?? "");
        if (k.base === pk.base && (k.part === pk.part || (pk.part === 0 && k.part === null))) return hit(s, e);
      }
    }
    if (want.length >= 5) {
      for (const s of order) for (const e of show.episodes.get(s)!) {
        const have = norm(e.name ?? "");
        if (have.length >= 5 && (have.startsWith(want) || want.startsWith(have))) return hit(s, e);
      }
      for (const s of order) for (const e of show.episodes.get(s)!) if (close(norm(e.name ?? ""), want)) return hit(s, e);
    }
    // "New 2019: Freshly Brewed: Seth Rogen: We Have The Meats": try the name's later parts.
    const bits = ep.name.split(": ");
    for (let k = 1; k < bits.length; k++) {
      const tail = norm(bits.slice(k).join(": "));
      if (tail.length < 5) continue;
      for (const s of order) for (const e of show.episodes.get(s)!) {
        const have = norm(e.name ?? "");
        if (have === tail || (have.length >= 5 && (have.includes(tail) || tail.includes(have)))) return hit(s, e);
      }
    }
    if (n && ep.season == null) {
      const e = show.episodes.get(1)?.find((x) => x.episodeNumber === Number(n[1]));
      if (e) return hit(1, e);
    }
    return null;
  };

  const formats = (await db.execute<{ id: number; name: string }>(sql`select id, name from viewing_formats where name = 'Netflix'`)).rows;
  if (!formats.length) throw new Error("No Netflix viewing format.");
  const netflix = Number(formats[0].id);
  const existing = (await db.execute<{ tmdb_tv_id: number; season_number: number; episode_number: number; d: string }>(
    sql`select tmdb_tv_id, season_number, episode_number, watched_on::text d from tv_watches`)).rows;
  const logged = (m: Match, date: string) => existing.some((x) =>
    Number(x.tmdb_tv_id) === m.tmdbTvId && x.season_number === m.seasonNumber && x.episode_number === m.episodeNumber &&
    Math.abs(new Date(x.d).getTime() - new Date(date).getTime()) <= 864e5);

  const report: string[] = [];
  const toAdd: (Match & { date: string })[] = [];
  const seenKey = new Set<string>();
  const kidsShows = new Set<string>();
  const unmatched: string[] = [];
  let already = 0, repeats = 0;
  for (const ep of eps) {
    let show = ep.show ? await resolve(ep.show) : null;
    let m = show ? find(show, ep) : null;
    for (const alt of m ? [] : ep.alternatives ?? []) {
      const s2 = await resolve(alt.show);
      const m2 = s2 ? find(s2, { ...ep, ...alt }) : null;
      if (m2) { show = s2; m = m2; break; }
    }
    if (!show) { unmatched.push(`${ep.row.date} ${ep.row.title} (no TMDB show "${ep.show}")`); continue; }
    if (show.genres.includes("Kids") && !flags.has("--include-kids")) { kidsShows.add(show.name); continue; }
    if (!m) {
      unmatched.push(`${ep.row.date} ${ep.row.title} (not found in ${show.name})`);
      if (ep.season == null && !/: (?:Episode|Chapter|Part) /.test(ep.row.title)) tvFilmRows.add(ep.row);
      continue;
    }
    const key = `${m.tmdbTvId}|${m.seasonNumber}|${m.episodeNumber}|${ep.row.date}`;
    if (seenKey.has(key)) { repeats++; continue; }
    seenKey.add(key);
    if (logged(m, ep.row.date)) { already++; continue; }
    toAdd.push({ ...m, date: ep.row.date });
    report.push(`${ep.row.date}  ${m.show} S${m.seasonNumber}E${m.episodeNumber} ${m.episodeName ?? ""}   ← ${ep.row.title}`);
  }

  const byShow = new Map<string, number>();
  for (const a of toAdd) byShow.set(a.show, (byShow.get(a.show) ?? 0) + 1);
  console.log(`to add: ${toAdd.length} episodes of ${byShow.size} shows; already logged ${already}; repeats ${repeats}; unmatched ${unmatched.length}; kids' shows skipped: ${[...kidsShows].join(", ") || "none"}`);
  console.log([...byShow.entries()].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(" | "));
  fs.mkdirSync("reports", { recursive: true });
  fs.writeFileSync("reports/netflix-import.txt", [
    `ADDED (${toAdd.length})`, ...report, "", `NOT MATCHED (${unmatched.length})`, ...unmatched, "", `KIDS' SHOWS SKIPPED`, ...kidsShows,
  ].join("\n"));

  if (!dryRun && toAdd.length) {
    // The shows and seasons go into SpineFind's TMDB copy (as when you open a show), then the watches in one batch.
    const { ensureShow, ensureSeason } = await import("../src/db/tv");
    const seasons = [...new Set(toAdd.map((a) => `${a.tmdbTvId}|${a.seasonNumber}`))];
    for (const id of new Set(toAdd.map((a) => a.tmdbTvId))) await ensureShow(id);
    for (const s of seasons) { const [id, n] = s.split("|").map(Number); await ensureSeason(id, n); }
    await db.execute(sql`
      insert into tv_watches (tmdb_tv_id, season_number, episode_number, watched_on, format_id, from_memory, notes)
      select t, s, e, d::date, ${netflix}, false, 'Netflix viewing history'
      from unnest(${sql.param(toAdd.map((a) => a.tmdbTvId))}::int[], ${sql.param(toAdd.map((a) => a.seasonNumber))}::int[],
                  ${sql.param(toAdd.map((a) => a.episodeNumber))}::int[], ${sql.param(toAdd.map((a) => a.date))}::text[]) as x(t, s, e, d)`);
    console.log(`added ${toAdd.length} TV watches`);
  }
  if (flags.has("--films")) await queueFilms(db, [...filmRows, ...tvFilmRows], tvFilmRows, netflix, dryRun);
  await client.close();
}

/** Films to Review → From Netflix: those not in the film log within two days of the Netflix date. */
async function queueFilms(db: ReturnType<typeof createDb>["db"], filmRows: Row[], strict: Set<Row>, formatId: number, dryRun: boolean) {
  const logged = (await db.execute<{ title: string; tmdb_id: number | null; d: string; fmt: string }>(sql`
    select w.title, w.tmdb_id, w.watched_on::text d, f.name fmt from watches w join viewing_formats f on f.id = w.format_id`)).rows;
  const near = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= 2 * 864e5;
  const queued: string[] = [];
  let skipped = 0;
  for (const r of filmRows) {
    if (!norm(r.title) || r.title.startsWith(": ")) continue;
    const match = await matchFilm(r.title, null).catch(() => null);
    let candidates = (match?.candidates ?? []).map((c) => ({ tmdbId: c.tmdbId, title: c.title, year: c.year, posterPath: c.posterPath, via: c.via }));
    if (!candidates.length) {
      candidates = (await searchMovies(r.title).catch(() => [])).slice(0, 5)
        .map((c) => ({ tmdbId: c.tmdbId, title: c.title, year: c.year, posterPath: c.posterPath, via: "search" }));
    }
    // Same-title suggestions only: a looser one must not decide "already logged" (Super Mario ≠ Cliff Booth).
    const ids = new Set(candidates.filter((c) => norm(c.title) === norm(r.title)).map((c) => c.tmdbId));
    if (strict.has(r) && !ids.size) continue;
    const sameFilm = logged.filter((w) => norm(w.title) === norm(r.title) || (w.tmdb_id != null && ids.has(Number(w.tmdb_id))));
    if (sameFilm.some((w) => near(w.d, r.date))) { skipped++; continue; }
    const other = sameFilm.sort((a, b) => b.d.localeCompare(a.d)).slice(0, 3)
      .map((w) => `${new Date(w.d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })} (${w.fmt})`);
    const note = other.length ? `You've logged it on ${other.join(", ")}` : null;
    queued.push(`${r.date} ${r.title} → ${candidates[0] ? `${candidates[0].title} (${candidates[0].year})` : "no TMDB match"}${note ? `  [${note}]` : ""}`);
    if (dryRun) continue;
    await db.insert(importCandidates)
      .values({ source: "netflix", title: r.title, watchedOn: r.date, formatId, candidates, note })
      .onConflictDoNothing();
  }
  console.log(`films: ${queued.length} ${dryRun ? "would go" : "sent"} to Review → From Netflix; ${skipped} already logged`);
  fs.appendFileSync("reports/netflix-import.txt", ["", `FILMS FOR REVIEW (${queued.length})`, ...queued].join("\n"));
}

function romanToInt(s: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10 };
  return [...s.toUpperCase()].reduce((n, c, i, a) => n + (v[c] < (v[a[i + 1]] ?? 0) ? -v[c] : v[c]), 0);
}

main().then(() => process.exit(0), (e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
