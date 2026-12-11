"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

const PULL = 70; // px past the top to trigger
const MAX = 110;
const STALE_MS = 3 * 60 * 1000; // back to the app after this long: fetch fresh data

/**
 * Pull down at the top of a page to refetch its data (router.refresh: the server re-runs the page's queries,
 * nothing is reloaded). Only when SpineFind runs as a Home Screen web app: Safari proper has its own
 * pull-to-refresh. In both, coming back to the app after a few minutes away refreshes the page.
 */
export function PullToRefresh() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [pull, setPull] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const pullRef = useRef(0);

  useEffect(() => {
    const refresh = () => startTransition(() => router.refresh());

    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > STALE_MS) refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const standalone = window.matchMedia("(display-mode: standalone)").matches
      || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (!standalone) return () => document.removeEventListener("visibilitychange", onVisibility);

    const set = (v: number) => { pullRef.current = v; setPull(v); };
    const onStart = (e: TouchEvent) => {
      start.current = window.scrollY <= 0 && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    };
    const onMove = (e: TouchEvent) => {
      if (!start.current) return;
      const dy = e.touches[0].clientY - start.current.y;
      const dx = Math.abs(e.touches[0].clientX - start.current.x);
      // Only a downward, mostly vertical drag from the very top (not a sideways scroll of the year chips).
      if (dy <= 0 || dx > dy || window.scrollY > 0) { if (pullRef.current) set(0); return; }
      set(Math.min(MAX, dy * 0.5));
    };
    const onEnd = () => {
      if (pullRef.current >= PULL) refresh();
      start.current = null;
      set(0);
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: true });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, [router]);

  const shown = pending || pull > 8;
  if (!shown) return null;
  const ready = pull >= PULL;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-2 z-50 flex justify-center" role="status" aria-live="polite"
      style={{ transform: `translateY(${pending ? 40 : pull * 0.6}px)` }}>
      <span className={`flex size-9 items-center justify-center rounded-full border border-stone-200 bg-white text-lg shadow dark:border-stone-700 dark:bg-stone-900 ${pending ? "animate-spin" : ""}`}
        style={pending ? undefined : { transform: `rotate(${pull * 3}deg)`, opacity: Math.min(1, pull / PULL) }}
        aria-label={pending ? "Refreshing" : ready ? "Release to refresh" : "Pull to refresh"}>
        ↻
      </span>
    </div>
  );
}
