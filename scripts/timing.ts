/**
 * Times the queries behind the main pages (3 warm runs each). Read-only, so run it against live with the
 * assistant login:  DATABASE_URL=$ASSISTANT_PROD_DATABASE_URL TMDB_READ_TOKEN= npx tsx --conditions=react-server scripts/timing.ts
 * Numbers from this PC include ~15-20 ms of round trip to Neon (London) per query; from Azure it is a few ms.
 */
import { searchShelf, searchWatches, pickFilms, listReviews, shelfTotals, watchYears } from "../src/db/queries";
import { watchStats, personLookup } from "../src/db/stats";
import { valueReport } from "../src/db/value";
import { tvLog, recentShows, seenShows, showPage } from "../src/db/tv";
import { listWatchlist } from "../src/db/watchlist";
import { listImports } from "../src/db/imports";
import { findFilmSuggestions } from "../src/db/suggestions";

const cases: [string, () => Promise<unknown>][] = [
  ["shelf (all)", () => searchShelf({})],
  ["shelf search 'alien'", () => searchShelf({ q: "alien" })],
  ["shelf totals", () => shelfTotals()],
  ["film log page", () => searchWatches({})],
  ["watch years", () => watchYears()],
  ["stats all time", () => watchStats(undefined, "log")],
  ["stats every film seen", () => watchStats(undefined, "seen")],
  ["stats person lookup", () => personLookup("Bill Paxton", undefined, undefined, "log")],
  ["value 12m", () => valueReport("12m")],
  ["tv log page 1", () => tvLog(1)],
  ["tv recent shows", () => recentShows()],
  ["tv seen shows", () => seenShows()],
  ["tv show page (Voyager)", () => showPage(1855, 4)],
  ["watchlist", () => listWatchlist()],
  ["review list", () => listReviews(1)],
  ["review netflix", () => listImports(1)],
  ["pick unwatched", () => pickFilms({ mode: "unwatched" })],
  ["pick rewatch 5y", () => pickFilms({ mode: "rewatch", notSeenYears: 5 })],
  ["log-a-film suggestions", () => findFilmSuggestions("star")],
];
(async () => {
  for (const [name, fn] of cases) {
    try {
      await fn();
      const t: number[] = [];
      for (let i = 0; i < 3; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
      console.log(`${name.padEnd(28)} ${t.map((x) => x.toFixed(0).padStart(5)).join(" ")} ms`);
    } catch (e) { console.log(`${name.padEnd(28)} ERROR ${(e as Error).message.slice(0, 120)}`); }
  }
  process.exit(0);
})();
