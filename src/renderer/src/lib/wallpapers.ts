import type { CSSProperties } from "react";
import { type Wallpaper, WALLPAPERS } from "../../../shared/settings";

export const WALLPAPER_LABELS: Readonly<Record<Wallpaper, string>> = {
  monet: "Sunrise",
  vangogh: "Starry night",
  hokusai: "Great wave",
  none: "None",
};

const backgrounds = {
  monet: { dusk: "linear-gradient(170deg, #272840, #864958)", day: "linear-gradient(170deg, #d6e6fc, #ffd4b1)" },
  vangogh: { dusk: "linear-gradient(140deg, #131934, #374376)", day: "linear-gradient(140deg, #c4cffb, #f1eaff)" },
  hokusai: { dusk: "linear-gradient(155deg, #0c343a, #285876)", day: "linear-gradient(155deg, #c1ebe1, #c3dbf6)" },
};

export function wallpaperImages(id: Wallpaper) {
  return id === "none" ? undefined : backgrounds[id];
}

const LOOP = "pigna:wallpaper-loop";

/** The wallpaper after this one when they loop: every one but none, in the picker's order. */
export function nextWallpaper(id: Wallpaper): Wallpaper {
  const painted = WALLPAPERS.filter((other) => other !== "none");
  return painted[(painted.indexOf(id as (typeof painted)[number]) + 1) % painted.length] as Wallpaper;
}

function readLoop(storage: Pick<Storage, "getItem">): { picked: unknown; shown: Wallpaper } | undefined {
  try {
    const saved = JSON.parse(storage.getItem(LOOP) ?? "null") as { picked?: unknown; shown?: unknown } | null;
    return saved && WALLPAPERS.includes(saved.shown as Wallpaper) ? { picked: saved.picked, shown: saved.shown as Wallpaper } : undefined;
  } catch {
    return undefined;
  }
}

/** The wallpaper a new empty state shows: the one picked, or while they loop (settings.wallpaperLoop), the one after
 * the last shown. Where the loop is stays in localStorage, so it goes on after a restart; picking another wallpaper
 * starts it again from that one (from the first for none). */
export function loopWallpaper(picked: Wallpaper, loop: boolean, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): Wallpaper {
  if (!loop) return picked;
  const last = readLoop(storage);
  const shown = last?.picked === picked ? nextWallpaper(last.shown) : picked === "none" ? nextWallpaper("none") : picked;
  storage.setItem(LOOP, JSON.stringify({ picked, shown }));
  return shown;
}

/** The CSS variables `.hero` and `.wallpaper-thumb` paint with (styles.css), which pick dusk or day by the appearance. */
export function wallpaperStyle(id: Wallpaper): CSSProperties | undefined {
  const found = wallpaperImages(id);
  return found && ({ "--wallpaper-dusk": found.dusk, "--wallpaper-day": found.day } as CSSProperties);
}
