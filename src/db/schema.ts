import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  pgView,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** 'plex': a film in the Plex library on Tim's PC, kept in step by scripts/plex-sync.ts (no spine). */
export const location = pgEnum("location", ["shelf", "loft", "gone", "plex"]);
export const itemType = pgEnum("item_type", ["film", "tv_season", "episode"]);
export const mediaFormat = pgEnum("media_format", ["4K UltraHD", "Blu Ray", "DVD", "HD DVD", "Plex"]);
export const formatKind = pgEnum("format_kind", ["disc", "cinema", "streaming", "tv", "download", "other"]);
export const flagKind = pgEnum("flag_kind", [
  "format_mismatch",
  "title_near_miss",
  "missing_year",
  "tmdb_unmatched",
  "new_format",
]);
export const flagStatus = pgEnum("flag_status", ["open", "resolved", "dismissed"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/** A box on the shelf: the spine you look for. */
export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    spineColours: text("spine_colours").array().notNull(),
    location: location("location").notNull().default("shelf"),
    notes: text("notes"),
    /** For a Plex film (location 'plex'): its Plex guid, e.g. plex://movie/5d77…, which the sync matches on. */
    plexGuid: text("plex_guid"),
    ...timestamps,
  },
  (t) => [index("products_title_idx").on(t.title), uniqueIndex("products_plex_guid_idx").on(t.plexGuid)],
);

/**
 * Which film a box entry or watch is: its TMDB film once linked, otherwise the
 * title + year as entered. Joins and rewatch counts go through this, so two
 * spellings linked to the same TMDB film count as one film.
 */
const filmKeySql = sql`coalesce('tmdb:' || tmdb_id::text, match_key)`;

/** A film, TV season or episode inside a box. */
export const items = pgTable(
  "items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    legacyNumber: integer("legacy_number"),
    position: integer("position").notNull(),
    title: text("title").notNull(),
    releaseYear: integer("release_year"),
    itemType: itemType("item_type").notNull().default("film"),
    format: mediaFormat("format").notNull(),
    watchedBeforeLogging: boolean("watched_before_logging").notNull().default(false),
    matchKey: text("match_key").notNull(),
    tmdbId: integer("tmdb_id"),
    filmKey: text("film_key").generatedAlwaysAs(filmKeySql),
    ...timestamps,
  },
  (t) => [
    index("items_product_idx").on(t.productId),
    index("items_match_key_idx").on(t.matchKey),
    index("items_film_key_idx").on(t.filmKey),
    uniqueIndex("items_legacy_number_idx").on(t.legacyNumber),
  ],
);

/** Where a watch happened. User-editable; `kind` decides what counts as a disc watch. */
export const viewingFormats = pgTable("viewing_formats", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  kind: formatKind("kind").notNull(),
  aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
});

/** One row per viewing. */
export const watches = pgTable(
  "watches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    legacyRow: integer("legacy_row"),
    title: text("title").notNull(),
    releaseYear: integer("release_year"),
    watchedOn: date("watched_on").notNull(),
    formatId: integer("format_id")
      .notNull()
      .references(() => viewingFormats.id),
    formatFromMemory: boolean("format_from_memory").notNull().default(false),
    matchKey: text("match_key").notNull(),
    tmdbId: integer("tmdb_id"),
    filmKey: text("film_key").generatedAlwaysAs(filmKeySql),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [
    index("watches_match_key_idx").on(t.matchKey),
    // (film, date): a film's watches and its latest one straight from the index (Pick's "not seen in N years").
    index("watches_film_key_watched_on_idx").on(t.filmKey, t.watchedOn),
    index("watches_watched_on_idx").on(t.watchedOn),
  ],
);

/** TMDB details, fetched once and shared by items and watches. */
export const films = pgTable("films", {
  tmdbId: integer("tmdb_id").primaryKey(),
  imdbId: text("imdb_id"),
  title: text("title").notNull(),
  originalTitle: text("original_title"),
  releaseDate: date("release_date"),
  /** First UK release (cinema, else any), which often differs from the first release worldwide. */
  ukReleaseDate: date("uk_release_date"),
  runtimeMinutes: integer("runtime_minutes"),
  directors: text("directors").array(),
  genres: text("genres").array(),
  posterPath: text("poster_path"),
  overview: text("overview"),
  keywords: text("keywords").array(),
  /** ISO 3166-1 codes of the production countries, e.g. {US} or {HK}. */
  countries: text("countries").array(),
  /** ISO 639-1 code of the original language, e.g. "en", "cn". */
  originalLanguage: text("original_language"),
  /** UK (BBFC) certificate, e.g. "15", "18". */
  ukCertificate: text("uk_certificate"),
  collectionId: integer("collection_id"),
  collectionName: text("collection_name"),
  voteAverage: real("vote_average"),
  voteCount: integer("vote_count"),
  /** Set when the full record (credits, keywords, titles) has been stored. */
  enrichedAt: timestamp("enriched_at", { withTimezone: true }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

/** An actor or crew member, stored once and linked to every film they're credited on. */
export const people = pgTable("people", {
  tmdbPersonId: integer("tmdb_person_id").primaryKey(),
  /** TMDB's gender code: 1 female, 2 male, 3 non-binary; null when TMDB doesn't say. */
  gender: integer("gender"),
  name: text("name").notNull(),
  profilePath: text("profile_path"),
});

export const creditRole = pgEnum("credit_role", ["cast", "crew"]);

/** Who was in or made a film: the top-billed cast plus key crew (director, writers, composer, cinematographer, editor). */
export const filmCredits = pgTable(
  "film_credits",
  {
    id: serial("id").primaryKey(),
    tmdbId: integer("tmdb_id").notNull().references(() => films.tmdbId, { onDelete: "cascade" }),
    personId: integer("person_id").notNull().references(() => people.tmdbPersonId, { onDelete: "cascade" }),
    role: creditRole("role").notNull(),
    /** "Actor" for cast; the TMDB job for crew, e.g. "Director", "Screenplay". */
    job: text("job").notNull(),
    character: text("character"),
    /** Billing order for cast (0 = top billed). */
    billing: integer("billing"),
  },
  (t) => [
    uniqueIndex("film_credits_unique_idx").on(t.tmdbId, t.personId, t.role, t.job),
    index("film_credits_person_idx").on(t.personId),
  ],
);

/** Every title a film is known by: TMDB's (UK) title, the original title, and alternative titles by country. */
export const filmTitles = pgTable(
  "film_titles",
  {
    id: serial("id").primaryKey(),
    tmdbId: integer("tmdb_id").notNull().references(() => films.tmdbId, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** "tmdb" | "original" | "alternative" */
    kind: text("kind").notNull(),
    /** ISO 3166-1 country for alternative titles (GB, US, …). */
    country: text("country"),
  },
  (t) => [uniqueIndex("film_titles_unique_idx").on(t.tmdbId, t.title, t.country), index("film_titles_tmdb_idx").on(t.tmdbId)],
);

export const matchStatus = pgEnum("match_status", ["auto", "review", "confirmed", "rejected", "unmatched"]);

/**
 * How each film as you entered it (normalised title + year) was matched to TMDB.
 * auto = exact title + year; review = a likely candidate for you to confirm;
 * confirmed = you picked it (or picked it from suggestions); rejected = none of the
 * candidates was right; unmatched = nothing found.
 */
export const tmdbMatches = pgTable("tmdb_matches", {
  matchKey: text("match_key").primaryKey(),
  /** The title as you entered it (most common spelling) and its year. */
  title: text("title").notNull(),
  releaseYear: integer("release_year"),
  status: matchStatus("status").notNull(),
  tmdbId: integer("tmdb_id"),
  /** Why it matched, e.g. "exact", "alternative title (GB)", "year +1". */
  method: text("method"),
  /** Candidates to choose from when reviewing: [{ tmdbId, title, year, via, posterPath }]. */
  candidates: jsonb("candidates"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Things for the user to check. Dismissed flags are not raised again. */
export const reviewFlags = pgTable("review_flags", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: flagKind("kind").notNull(),
  itemId: uuid("item_id").references(() => items.id, { onDelete: "cascade" }),
  watchId: uuid("watch_id").references(() => watches.id, { onDelete: "cascade" }),
  detail: text("detail").notNull(),
  status: flagStatus("status").notNull().default("open"),
  ...timestamps,
});

/**
 * Watched status per item. Films count as watched if flagged before logging or
 * if a watch of the same film was on this kind of copy: a disc format for a disc,
 * the "Plex" viewing format for a Plex film. TV items are null. (The disc_* names
 * predate Plex: read them as "watches of this copy".)
 */
// Per item, not grouped over all items: a lateral count lets a lookup of some items (a Shelf page) touch only
// those, where GROUP BY i.id worked out every item each time (972 ms → 2 ms for a page, Dec 2026).
export const itemWatchStatus = pgView("item_watch_status", {
  itemId: uuid("item_id").notNull(),
  watched: boolean("watched"),
  discWatchCount: integer("disc_watch_count").notNull(),
  lastDiscWatch: date("last_disc_watch"),
}).as(sql`
  select
    i.id as item_id,
    case
      when i.item_type <> 'film' then null
      else i.watched_before_logging or w.n > 0
    end as watched,
    w.n::int as disc_watch_count,
    w.last as last_disc_watch
  from items i
  cross join lateral (
    select count(*) as n, max(w.watched_on) as last
    from watches w
    where w.film_key = i.film_key
      and w.format_id in (select id from viewing_formats
        where case when i.format::text = 'Plex' then lower(name) = 'plex' else kind = 'disc' end)
  ) w
`);


/** UK streaming services (from TMDB / JustWatch), and which ones you subscribe to. */
export const streamingServices = pgTable("streaming_services", {
  providerId: integer("provider_id").primaryKey(),
  name: text("name").notNull(),
  logoPath: text("logo_path"),
  /** TMDB's UK display order: the big services first. */
  priority: integer("priority").notNull().default(999),
  subscribed: boolean("subscribed").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Where a film can be watched in the UK, looked up live and kept for a day. */
export const filmAvailability = pgTable("film_availability", {
  tmdbId: integer("tmdb_id").primaryKey(),
  offers: jsonb("offers").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Films you've seen at some point but have no logged watch for (and may not own). Count as watched. */
export const seenFilms = pgTable(
  "seen_films",
  {
    /** The film (as items/watches film_key): 'tmdb:<id>' when linked, else normalised title|year. */
    filmKey: text("film_key").primaryKey(),
    tmdbId: integer("tmdb_id"),
    title: text("title").notNull(),
    releaseYear: integer("release_year"),
    /** Where it was marked: 'pick' (Seen it before), 'seen-page' (Seen before?), 'imdb' (IMDb watch history). */
    source: text("source").notNull().default("app"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("seen_films_tmdb_idx").on(t.tmdbId)],
);

/** A conversation with the SpineFind assistant. */
export const assistantConversations = pgTable("assistant_conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  ...timestamps,
});

/**
 * Every message of a conversation exactly as sent to / received from Claude
 * (text, tool calls, tool results, thinking), so a conversation can be
 * continued later. `usage` and `cost_usd` are on Claude's replies.
 */
export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id").notNull().references(() => assistantConversations.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: jsonb("content").notNull(),
    usage: jsonb("usage"),
    costUsd: real("cost_usd"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("assistant_messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

/**
 * Films Tim wants to watch: from his IMDb watchlist (source 'imdb'; an upload adds new films and drops
 * ones gone from IMDb) or added in the app (source 'app', never dropped by an upload). A film leaves the
 * list once it's watched or marked seen, or when he removes it (see watchlistRemoved).
 */
export const watchlist = pgTable(
  "watchlist",
  {
    filmKey: text("film_key").primaryKey(),
    tmdbId: integer("tmdb_id").notNull(),
    imdbId: text("imdb_id"),
    title: text("title").notNull(),
    releaseYear: integer("release_year"),
    /** When it went on the list (IMDb's "Created"). */
    addedOn: date("added_on"),
    source: text("source").notNull().default("imdb"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("watchlist_tmdb_idx").on(t.tmdbId)],
);

/**
 * Films you took off the watchlist in the app (not by watching them), kept whole so the removal can be
 * undone and so a later IMDb upload doesn't put them back. Adding a film again in the app clears it.
 */
export const watchlistRemoved = pgTable("watchlist_removed", {
  filmKey: text("film_key").primaryKey(),
  tmdbId: integer("tmdb_id").notNull(),
  imdbId: text("imdb_id"),
  title: text("title").notNull(),
  releaseYear: integer("release_year"),
  addedOn: date("added_on"),
  source: text("source").notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---- TV: entirely separate from films. The episode is the unit; seasons and series are worked out from episodes.

/** A TV series from TMDB (its TV ids are a separate space from film ids). */
export const tvShows = pgTable("tv_shows", {
  tmdbTvId: integer("tmdb_tv_id").primaryKey(),
  name: text("name").notNull(),
  originalName: text("original_name"),
  firstAirDate: date("first_air_date"),
  lastAirDate: date("last_air_date"),
  /** TMDB's status, e.g. "Returning Series", "Ended". */
  status: text("status"),
  numberOfSeasons: integer("number_of_seasons"),
  numberOfEpisodes: integer("number_of_episodes"),
  genres: text("genres").array().notNull().default(sql`'{}'::text[]`),
  networks: text("networks").array().notNull().default(sql`'{}'::text[]`),
  creators: text("creators").array().notNull().default(sql`'{}'::text[]`),
  posterPath: text("poster_path"),
  overview: text("overview"),
  voteAverage: real("vote_average"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A season of a show. Season 0 is TMDB's "Specials". */
export const tvSeasons = pgTable(
  "tv_seasons",
  {
    tmdbTvId: integer("tmdb_tv_id").notNull().references(() => tvShows.tmdbTvId, { onDelete: "cascade" }),
    seasonNumber: integer("season_number").notNull(),
    name: text("name"),
    airDate: date("air_date"),
    episodeCount: integer("episode_count"),
    posterPath: text("poster_path"),
    /** When its episode list was last fetched (null until first needed). */
    episodesFetchedAt: timestamp("episodes_fetched_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.tmdbTvId, t.seasonNumber] })],
);

export const tvEpisodes = pgTable(
  "tv_episodes",
  {
    tmdbTvId: integer("tmdb_tv_id").notNull().references(() => tvShows.tmdbTvId, { onDelete: "cascade" }),
    seasonNumber: integer("season_number").notNull(),
    episodeNumber: integer("episode_number").notNull(),
    name: text("name"),
    airDate: date("air_date"),
    runtime: integer("runtime"),
    tmdbEpisodeId: integer("tmdb_episode_id"),
  },
  (t) => [primaryKey({ columns: [t.tmdbTvId, t.seasonNumber, t.episodeNumber] })],
);

/** One viewing of one episode. A whole season logged at once is one row per episode. */
export const tvWatches = pgTable(
  "tv_watches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tmdbTvId: integer("tmdb_tv_id").notNull().references(() => tvShows.tmdbTvId),
    seasonNumber: integer("season_number").notNull(),
    episodeNumber: integer("episode_number").notNull(),
    watchedOn: date("watched_on").notNull(),
    formatId: integer("format_id").notNull().references(() => viewingFormats.id),
    /** Logged in bulk from memory (e.g. "watched the whole season") rather than as it was watched. */
    fromMemory: boolean("from_memory").notNull().default(false),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("tv_watches_show_idx").on(t.tmdbTvId, t.seasonNumber, t.episodeNumber),
    index("tv_watches_date_idx").on(t.watchedOn),
  ],
);

/** TV episodes seen with no dated watch (e.g. from IMDb: a whole series marked seen = every episode). */
export const tvSeen = pgTable(
  "tv_seen",
  {
    tmdbTvId: integer("tmdb_tv_id").notNull().references(() => tvShows.tmdbTvId, { onDelete: "cascade" }),
    seasonNumber: integer("season_number").notNull(),
    episodeNumber: integer("episode_number").notNull(),
    /** 'imdb-series' (whole series marked on IMDb), 'imdb-episode', or 'app'. */
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tmdbTvId, t.seasonNumber, t.episodeNumber] })],
);
/**
 * Something you pay for: a streaming service, or one part of a bundle such as Sky (bundle = "Sky").
 * role: "service" counts against the watches on its formats; "extra" (Multiscreen, HD) has its cost
 * shared across the bundle's other parts; "untracked" (sport) is paid for but never logged.
 */
export const subscriptions = pgTable("subscriptions", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  bundle: text("bundle"),
  role: text("role").notNull().default("service"),
  /** Last day paid for; null while it's still running. */
  endedOn: date("ended_on"),
  notes: text("notes"),
  ...timestamps,
});

/** A subscription's monthly price from a date on; the first one is when it started. */
export const subscriptionPrices = pgTable(
  "subscription_prices",
  {
    subscriptionId: integer("subscription_id").notNull().references(() => subscriptions.id, { onDelete: "cascade" }),
    fromDate: date("from_date").notNull(),
    monthlyPence: integer("monthly_pence").notNull(),
    /** A guess (e.g. a standalone price for a part of a bundle) until the real figure is known. */
    estimated: boolean("estimated").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.subscriptionId, t.fromDate] })],
);

/** The viewing formats a subscription pays for, e.g. Sky Cinema → Sky Movies, Paramount +. */
export const subscriptionFormats = pgTable(
  "subscription_formats",
  {
    subscriptionId: integer("subscription_id").notNull().references(() => subscriptions.id, { onDelete: "cascade" }),
    formatId: integer("format_id").notNull().references(() => viewingFormats.id),
  },
  (t) => [primaryKey({ columns: [t.subscriptionId, t.formatId] })],
);

/**
 * Films from a streaming service's viewing history, waiting for you to say whether you watched them
 * (others may share the profile). Added ones become watches; "not me" ones are kept so a re-import skips them.
 */
export const importCandidates = pgTable(
  "import_candidates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** e.g. "netflix". */
    source: text("source").notNull(),
    /** The title as the service shows it. */
    title: text("title").notNull(),
    watchedOn: date("watched_on").notNull(),
    formatId: integer("format_id").notNull().references(() => viewingFormats.id),
    /** TMDB films it might be, best first: [{ tmdbId, title, year, posterPath, via }]. */
    candidates: jsonb("candidates").notNull().default(sql`'[]'::jsonb`),
    /** e.g. "You logged it on 22 Jan 2016 (Plex)". */
    note: text("note"),
    /** pending | added | dismissed */
    status: text("status").notNull().default("pending"),
    watchId: uuid("watch_id").references(() => watches.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [uniqueIndex("import_candidates_unique_idx").on(t.source, t.title, t.watchedOn)],
);
