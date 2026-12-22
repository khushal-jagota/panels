/* index.html sets the theme attribute before first paint from the same saved choice, so the page
 * never flashes the other theme. */

export const APPEARANCE_KEY = "panels.appearance";
export const APPEARANCE_CHOICES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;
export type AppearanceChoice = (typeof APPEARANCE_CHOICES)[number]["value"];
export type Theme = "light" | "dark";

function stored(): AppearanceChoice {
  try {
    const value = localStorage.getItem(APPEARANCE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch {}
  return "system";
}

const systemDark = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export const appearance = $state<{ choice: AppearanceChoice; theme: Theme }>({ choice: "system", theme: "dark" });

function resolve(choice: AppearanceChoice): Theme {
  if (choice !== "system") return choice;
  return systemDark?.matches === false ? "light" : "dark";
}

function apply(): void {
  const theme = resolve(appearance.choice);
  appearance.theme = theme;
  const root = document.documentElement;
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  const ground = getComputedStyle(root).getPropertyValue("--stage-ground").trim();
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

export function startAppearance(): void {
  appearance.choice = stored();
  apply();
  systemDark?.addEventListener("change", apply);
  window.addEventListener("storage", (event) => {
    if (event.key !== APPEARANCE_KEY && event.key !== null) return;
    appearance.choice = stored();
    apply();
  });
}
