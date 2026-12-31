"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { suggestFilms, suggestTvShows, type FilmSuggestion, type ShowSuggestion } from "@/app/watches/actions";

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

/**
 * A film title box that suggests matches as you type: your own log and shelf
 * first, then TMDB (with posters). Picking one hands the whole suggestion to
 * `onPick`, so the parent can fill in the year and remember the TMDB id. With `withTv` (the Log page), TV shows
 * are suggested too, and picking one opens the show to log an episode.
 */
export function FilmTitleInput({
  name,
  value,
  onChange,
  onPick,
  placeholder,
  ariaLabel,
  className,
  required,
  withTv,
}: {
  name: string;
  value: string;
  onChange: (title: string) => void;
  onPick: (s: FilmSuggestion) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  required?: boolean;
  withTv?: boolean;
}) {
  const router = useRouter();
  const [suggestions, setSuggestions] = useState<FilmSuggestion[]>([]);
  const [shows, setShows] = useState<ShowSuggestion[]>([]);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const latest = useRef(0);
  const picked = useRef<string | null>(null);

  // Suggest shortly after typing stops; ignore answers to older keystrokes.
  useEffect(() => {
    if (!open || value === picked.current) return;
    const id = ++latest.current;
    const t = setTimeout(async () => {
      try {
        const [s, tv] = value.trim()
          ? await Promise.all([suggestFilms(value), withTv ? suggestTvShows(value) : Promise.resolve([])])
          : [[], []];
        if (id === latest.current) { setSuggestions(s); setShows(tv); setFailed(false); }
      } catch {
        // Usually a page left open across an update; say so rather than showing nothing.
        if (id === latest.current) { setSuggestions([]); setShows([]); setFailed(true); }
      }
    }, 200);
    return () => clearTimeout(t);
  }, [value, open, withTv]);

  // Shows whose name starts with what's typed come first ("Slow Horses"); others after the films.
  const typed = fold(value);
  const topShows = shows.filter((s) => typed && fold(s.name).startsWith(typed));
  const laterShows = shows.filter((s) => !topShows.includes(s));
  const openShow = (s: ShowSuggestion) => {
    setOpen(false);
    router.push(`/tv/${s.tmdbTvId}`);
  };

  const pick = (s: FilmSuggestion) => {
    picked.current = s.title;
    setSuggestions([]);
    setOpen(false);
    onPick(s);
  };

  return (
    <div className="relative min-w-0 flex-1">
      <input
        name={name}
        value={value}
        required={required}
        autoComplete="off"
        className={className}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-autocomplete="list"
        onChange={(e) => {
          picked.current = null;
          setOpen(true);
          onChange(e.target.value);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      />
      {failed && (
        <p role="status" className="mt-1 text-xs text-amber-700 dark:text-amber-400">
          Couldn&apos;t look up films. SpineFind may have been updated since this page opened.{" "}
          <button type="button" onClick={() => window.location.reload()} className="underline">Reload</button>
        </p>
      )}
      {open && (suggestions.length > 0 || shows.length > 0) && (
        <ul role="listbox"
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto rounded-lg border border-stone-200 bg-white shadow-lg dark:border-stone-700 dark:bg-stone-900">
          {topShows.map((s) => <ShowOption key={`tv|${s.tmdbTvId}`} s={s} onOpen={openShow} />)}
          {suggestions.map((s) => (
            <li key={`${s.source}|${s.title}|${s.year}|${s.tmdbId}`} role="option" aria-selected={false}>
              {/* onMouseDown so the pick lands before the input's blur closes the list. */}
              <button type="button" onMouseDown={(e) => { e.preventDefault(); pick(s); }} onClick={() => pick(s)}
                className="flex min-h-11 w-full items-center gap-3 px-3 py-1.5 text-left text-base hover:bg-stone-100 sm:text-sm dark:hover:bg-stone-800">
                {s.posterPath ? (
                  <Image src={`https://image.tmdb.org/t/p/w92${s.posterPath}`} alt="" width={28} height={42}
                    className="h-[42px] w-7 shrink-0 rounded-sm object-cover" />
                ) : (
                  <span className="h-[42px] w-7 shrink-0 rounded-sm bg-stone-200 dark:bg-stone-700" />
                )}
                <span className="min-w-0 flex-1 truncate">
                  {s.title}
                  {s.year && <span className="text-stone-500"> ({s.year})</span>}
                  {s.alsoKnownAs && <span className="block truncate text-xs text-stone-500">aka {s.alsoKnownAs}</span>}
                </span>
                {s.owned && <span className="rounded bg-emerald-100 px-1.5 text-xs text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200">owned</span>}
                {s.watches > 0 && <span className="text-xs text-stone-500">{s.watches}× watched</span>}
                {s.source === "tmdb" && <span className="text-xs text-stone-400">TMDB</span>}
              </button>
            </li>
          ))}
          {laterShows.map((s) => <ShowOption key={`tv|${s.tmdbTvId}`} s={s} onOpen={openShow} />)}
        </ul>
      )}
    </div>
  );
}

function ShowOption({ s, onOpen }: { s: ShowSuggestion; onOpen: (s: ShowSuggestion) => void }) {
  return (
    <li role="option" aria-selected={false}>
      <button type="button" onMouseDown={(e) => { e.preventDefault(); onOpen(s); }} onClick={() => onOpen(s)}
        className="flex min-h-11 w-full items-center gap-3 px-3 py-1.5 text-left text-base hover:bg-stone-100 sm:text-sm dark:hover:bg-stone-800">
        {s.posterPath ? (
          <Image src={`https://image.tmdb.org/t/p/w92${s.posterPath}`} alt="" width={28} height={42} className="h-[42px] w-7 shrink-0 rounded-sm object-cover" />
        ) : <span className="h-[42px] w-7 shrink-0 rounded-sm bg-stone-200 dark:bg-stone-700" />}
        <span className="min-w-0 flex-1 truncate">
          {s.name}{s.year && <span className="text-stone-500"> ({s.year})</span>}
          {s.watched > 0 && <span className="block truncate text-xs text-stone-500">{s.watched} episodes logged</span>}
        </span>
        <span className="rounded bg-violet-100 px-1.5 text-xs text-violet-900 dark:bg-violet-900/40 dark:text-violet-200">TV ›</span>
      </button>
    </li>
  );
}
