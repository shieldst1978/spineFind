"use client";

import { useActionState, useState } from "react";
import { addWatch, type FilmSuggestion, type LogWatchState } from "@/app/watches/actions";
import { FilmTitleInput } from "@/components/film-title-input";
import { FormatOptions } from "@/components/format-options";
import { DISC_TO_MEDIA } from "@/db/seed-formats";

const field =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-base dark:border-stone-700 dark:bg-stone-900";
const KINDS = [
  ["streaming", "Streaming (e.g. a new service)"],
  ["tv", "TV channel"],
  ["cinema", "Cinema"],
  ["disc", "Disc (counts as watching your copy)"],
  ["download", "Download"],
  ["other", "Other"],
] as const;

const CHIPS = 5;

type Format = { id: number; name: string; kind: string; uses: number; lastUsed?: string | null };

/** Pre-filled from Pick: the film and, when it's on one of your services, that format. */
export type LogWatchInitial = { title: string; year: number | null; tmdbId: number; formatId?: number };

export function LogWatchForm({ formats, today, initial, withTv }: { formats: Format[]; today: string; initial?: LogWatchInitial; withTv?: boolean }) {
  const [state, action, pending] = useActionState<LogWatchState, FormData>(addWatch, {});
  const [title, setTitle] = useState(initial?.title ?? "");
  const [year, setYear] = useState(initial?.year ? String(initial.year) : "");
  const [formatId, setFormatId] = useState(String(initial?.formatId ?? formats.find((f) => f.kind !== "disc")?.id ?? formats[0]?.id ?? ""));
  const [picked, setPicked] = useState<FilmSuggestion | null>(() => initial
    ? { title: initial.title, year: initial.year, owned: false, ownedFormat: null, watches: 0, alsoKnownAs: null, tmdbId: initial.tmdbId, posterPath: null, source: "tmdb" }
    : null);
  const [autoFormat, setAutoFormat] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(() => !formats.some((f) => f.lastUsed));
  // One-tap buttons: your five most recent formats, plus whichever is chosen if it isn't one of them.
  const recent = formats.filter((f) => f.lastUsed).slice(0, CHIPS);
  const chosen = formats.find((f) => String(f.id) === formatId);
  const chips = chosen && !recent.includes(chosen) ? [...recent, chosen] : recent;

  const pick = (s: FilmSuggestion) => {
    setTitle(s.title);
    setYear(s.year ? String(s.year) : "");
    setPicked(s);
    // A film you own: assume you watched your copy (4K UltraHD -> "4K Blu Ray").
    const discName = s.ownedFormat ? Object.entries(DISC_TO_MEDIA).find(([, media]) => media === s.ownedFormat)?.[0] : undefined;
    const disc = discName ? formats.find((f) => f.name === discName) : undefined;
    if (disc) {
      setFormatId(String(disc.id));
      setAutoFormat(disc.name);
    } else {
      setAutoFormat(null);
    }
  };


  return (
    <form action={action} className="space-y-5">
      <div className="space-y-1">
        <span className="text-sm font-medium">{withTv ? "What did you watch?" : "Film"}</span>
        <div className="flex">
          <FilmTitleInput name="title" required withTv={withTv} value={title} className={field} placeholder={withTv ? "A film or TV show" : "Start typing a title"} ariaLabel={withTv ? "Film or TV show title" : "Film title"}
            onChange={(t) => { setTitle(t); setPicked(null); }} onPick={pick} />
        </div>
        <input type="hidden" name="tmdb_id" value={picked?.tmdbId ?? ""} />
        {picked?.owned && (
          <p className="text-xs text-emerald-700 dark:text-emerald-400">
            {autoFormat
              ? `You own this on ${picked.ownedFormat}, so Where is set to ${autoFormat}. Change it if you watched it another way.`
              : "On your shelf: a disc format marks your copy as watched."}
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-sm font-medium">Release year</span>
          <input name="year" value={year} onChange={(e) => { setYear(e.target.value); setPicked(null); }}
            inputMode="numeric" pattern="[0-9]{4}" maxLength={4} placeholder="e.g. 1986" className={field} />
        </label>
        <label className="space-y-1">
          <span className="text-sm font-medium">Watched on</span>
          <input type="date" name="watched_on" defaultValue={today} max={today} className={field} aria-describedby="date-hint" />
          <span id="date-hint" className="text-xs text-stone-500">Leave blank for today</span>
        </label>
      </div>

      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">Where</legend>
        {showAll ? (
          <select name="format_id" value={formatId} onChange={(e) => { setFormatId(e.target.value); setAutoFormat(null); }} className={field} aria-label="Where">
            <FormatOptions formats={formats} />
            <option value="new">New format…</option>
          </select>
        ) : (
          <>
            <input type="hidden" name="format_id" value={formatId} />
            <div className="flex flex-wrap gap-2">
              {chips.map((f) => {
                const on = String(f.id) === formatId;
                return (
                  <button key={f.id} type="button" aria-pressed={on} onClick={() => { setFormatId(String(f.id)); setAutoFormat(null); }}
                    className={`rounded-full border px-3 py-1.5 text-sm ${on ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-300 bg-white text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300"}`}>
                    {f.name}
                  </button>
                );
              })}
              <button type="button" onClick={() => setShowAll(true)}
                className="rounded-full border border-dashed border-stone-300 px-3 py-1.5 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
                Other…
              </button>
            </div>
          </>
        )}
      </fieldset>

      {formatId === "new" && (
        <div className="grid gap-2 rounded-lg border border-stone-200 p-3 sm:grid-cols-2 dark:border-stone-800">
          <label className="space-y-1">
            <span className="text-sm">Name</span>
            <input name="new_format_name" required placeholder="e.g. Now TV" className={field} autoComplete="off" />
          </label>
          <label className="space-y-1">
            <span className="text-sm">Kind</span>
            <select name="new_format_kind" defaultValue="streaming" className={field}>
              {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
        </div>
      )}

      {state.error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{state.error}</p>
      )}

      <div className="flex gap-3">
        <button type="submit" disabled={pending}
          className="flex-1 rounded-lg bg-stone-900 px-4 py-2.5 font-medium text-white disabled:opacity-60 dark:bg-stone-100 dark:text-stone-900">
          {pending ? "Logging…" : "Log watch"}
        </button>
      </div>
    </form>
  );
}
