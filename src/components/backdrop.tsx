import { withBase } from "@/lib/base-path";

/** Photos for each section; each has a -vert (phones) and -horiz (wider screens) WebP, see /media/backgrounds. */
const SETS = {
  // Cinemas Tim goes to: his local one at night, South Bank (BFI Southbank) and the BFI IMAX.
  watches: ["cinema", "southbank", "imax"],
} as const;

/** Which photo of a set: changes on the hour, so it stays put while you move between a section's tabs. */
function current(set: keyof typeof SETS): string {
  const photos = SETS[set];
  return photos[Math.floor(Date.now() / 3_600_000) % photos.length];
}

/**
 * A full-screen photo behind a section's pages: the portrait shot on phones, the landscape one on wider
 * screens, under a wash of the page colour so text and cards stay readable in light and dark mode.
 */
export function Backdrop({ set }: { set: keyof typeof SETS }) {
  const photo = current(set);
  const src = (o: string) => withBase(`/media/backgrounds/${photo}-${o}.webp`);
  return (
    <div aria-hidden className="pointer-events-none fixed left-0 top-0 -z-10 h-lvh w-full overflow-hidden">
      <picture>
        <source media="(min-aspect-ratio: 1/1)" srcSet={src("horiz")} />
        <img src={src("vert")} alt="" decoding="async" className="h-full w-full scale-105 object-cover blur-[2px]" />
      </picture>
      <div className="absolute inset-0 bg-[var(--background)]/70" />
    </div>
  );
}
