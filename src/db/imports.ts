import "server-only";
import { and, asc, count, desc, eq } from "drizzle-orm";
import { db } from ".";
import { importCandidates, viewingFormats, watches } from "./schema";
import { enrichFilms, linkTmdbId } from "./film-link";
import { removeFromWatchlist } from "./watchlist";
import { matchKey } from "@/lib/match-key";
import { getMovie } from "@/lib/tmdb";

export type ImportFilm = { tmdbId: number; title: string; year: number | null; posterPath: string | null; via: string };
export type ImportRow = {
  id: string; source: string; title: string; watchedOn: string; format: string; note: string | null;
  candidates: ImportFilm[]; status: string;
};
export const IMPORT_PAGE = 20;

/** Films waiting for a yes/no (or, with done, the decided ones, latest first). */
export async function listImports(page = 1, done = false): Promise<{ rows: ImportRow[]; pending: number; decided: number }> {
  const rows = await db
    .select({
      id: importCandidates.id, source: importCandidates.source, title: importCandidates.title, watchedOn: importCandidates.watchedOn,
      format: viewingFormats.name, note: importCandidates.note, candidates: importCandidates.candidates, status: importCandidates.status,
    })
    .from(importCandidates)
    .innerJoin(viewingFormats, eq(viewingFormats.id, importCandidates.formatId))
    .where(done ? undefined : eq(importCandidates.status, "pending"))
    .orderBy(...(done ? [desc(importCandidates.updatedAt)] : [desc(importCandidates.watchedOn), asc(importCandidates.title)]))
    .limit(IMPORT_PAGE)
    .offset((page - 1) * IMPORT_PAGE);
  const counts = await db.select({ status: importCandidates.status, n: count() }).from(importCandidates).groupBy(importCandidates.status);
  const n = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  return {
    rows: rows.filter((r) => !done || r.status !== "pending").map((r) => ({ ...r, candidates: (r.candidates ?? []) as ImportFilm[] })),
    pending: n("pending"),
    decided: n("added") + n("dismissed"),
  };
}

/** "I watched it": logs the watch on the service's format and date, as the TMDB film picked (or as titled, unlinked). */
export async function acceptImport(id: string, pickedTmdbId: number | null): Promise<string | null> {
  const [c] = await db.select().from(importCandidates).where(and(eq(importCandidates.id, id), eq(importCandidates.status, "pending")));
  if (!c) return null;
  // A suggested film, or one found with the card's search (looked up on TMDB).
  let film: { tmdbId: number; title: string; year: number | null } | null = ((c.candidates ?? []) as ImportFilm[]).find((f) => f.tmdbId === pickedTmdbId) ?? null;
  if (!film && pickedTmdbId) {
    const m = await getMovie(pickedTmdbId).catch(() => null);
    if (m) film = { tmdbId: m.tmdbId, title: m.title, year: m.releaseDate ? Number(m.releaseDate.slice(0, 4)) : null };
  }
  const title = film?.title ?? c.title;
  const year = film?.year ?? null;
  const tmdbId = await linkTmdbId(title, year, film?.tmdbId ?? null);
  await db.transaction(async (tx) => {
    const [w] = await tx.insert(watches).values({
      title, releaseYear: year, watchedOn: c.watchedOn, formatId: c.formatId, formatFromMemory: false,
      matchKey: matchKey(title, year), tmdbId, notes: `${c.source === "netflix" ? "Netflix" : c.source} viewing history`,
    }).returning({ id: watches.id });
    await tx.update(importCandidates).set({ status: "added", watchId: w.id, updatedAt: new Date() }).where(eq(importCandidates.id, id));
  });
  await enrichFilms([tmdbId]);
  await removeFromWatchlist([tmdbId ? `tmdb:${tmdbId}` : matchKey(title, year)]);
  return title;
}

export async function dismissImport(id: string): Promise<void> {
  await db.update(importCandidates).set({ status: "dismissed", updatedAt: new Date() })
    .where(and(eq(importCandidates.id, id), eq(importCandidates.status, "pending")));
}

/** Back to the queue; an added one loses the watch it made. */
export async function reopenImport(id: string): Promise<void> {
  const [c] = await db.select().from(importCandidates).where(eq(importCandidates.id, id));
  if (!c || c.status === "pending") return;
  await db.transaction(async (tx) => {
    if (c.watchId) await tx.delete(watches).where(eq(watches.id, c.watchId));
    await tx.update(importCandidates).set({ status: "pending", watchId: null, updatedAt: new Date() }).where(eq(importCandidates.id, id));
  });
}

export async function importsPending(): Promise<number> {
  const [r] = await db.select({ n: count() }).from(importCandidates).where(eq(importCandidates.status, "pending"));
  return r?.n ?? 0;
}
