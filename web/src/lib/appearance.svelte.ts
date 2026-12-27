/* index.html sets the theme attribute before first paint from the same saved choice, so the page
 * never flashes the other theme. */

import { COMPACT_LAYOUT_MEDIA_QUERY } from "./compactLayout";

export const APPEARANCE_KEY = "panels.appearance";
export const APPEARANCE_CHOICES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;
export type AppearanceChoice = (typeof APPEARANCE_CHOICES)[number]["value"];
export type Theme = "light" | "dark";
export const COLOUR_KEY = "panels.colour";
export const COLOUR_CHOICES = [
  { value: "full", label: "Full" },
  { value: "calm", label: "Calm" },
  { value: "still", label: "Still" },
] as const;
export type ColourChoice = (typeof COLOUR_CHOICES)[number]["value"];

function stored(): AppearanceChoice {
  try {
    const value = localStorage.getItem(APPEARANCE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch {}
  return "system";
}

function storedColour(): ColourChoice {
  try {
    const value = localStorage.getItem(COLOUR_KEY);
    if (value === "full" || value === "still") return value;
  } catch {}
  return "calm";
}

const compact = typeof matchMedia === "function" ? matchMedia(COMPACT_LAYOUT_MEDIA_QUERY) : null;
const systemDark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export const appearance = $state<{ choice: AppearanceChoice; theme: Theme; colour: ColourChoice }>({ choice: "system", theme: "dark", colour: "calm" });

function resolve(choice: AppearanceChoice): Theme {
  if (choice !== "system") return choice;
  return systemDark?.matches === false ? "light" : "dark";
}

function apply(): void {
  const theme = resolve(appearance.choice);
  appearance.theme = theme;
  const root = document.documentElement;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  if (root.dataset.colour !== appearance.colour) root.dataset.colour = appearance.colour;
  // On a phone the page fills the screen, up to the line with the time.
  const ground = getComputedStyle(root).getPropertyValue(compact?.matches ? "--surface-1" : "--stage-ground").trim();
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta && ground) meta.content = ground;
}

export function setAppearance(choice: AppearanceChoice): void {
  appearance.choice = choice;
  try {
    if (choice === "system") localStorage.removeItem(APPEARANCE_KEY);
    else localStorage.setItem(APPEARANCE_KEY, choice);
  } catch {}
  apply();
}

export function setColour(colour: ColourChoice): void {
  appearance.colour = colour;
  try {
    if (colour === "calm") localStorage.removeItem(COLOUR_KEY);
    else localStorage.setItem(COLOUR_KEY, colour);
  } catch {}
  apply();
}

export function startAppearance(): void {
  appearance.choice = stored();
  appearance.colour = storedColour();
  apply();
  systemDark?.addEventListener("change", apply);
  compact?.addEventListener("change", apply);
  window.addEventListener("storage", (event) => {
    if (event.key !== APPEARANCE_KEY && event.key !== COLOUR_KEY && event.key !== null) return;
    appearance.choice = stored();
    appearance.colour = storedColour();
    apply();
  });
}
