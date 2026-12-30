import { writable } from "svelte/store";

type LoginKind = { name: string; login: string; page: string; /** What its removal there can do too. */ also?: string };
/** Where a person ends a login that the service did not confirm, and its name there. */
const LOGINS: Readonly<Record<string, LoginKind>> = {
  whatsapp_personal: { name: "WhatsApp", login: "the linked device", page: "https://faq.whatsapp.com/834124628020911" },
  github: { name: "GitHub", login: "GitHub CLI", page: "https://github.com/settings/applications", also: "That can also sign out gh in your own terminals." },
  fly_cloud: { name: "Fly.io", login: "Agent (auth.md)", page: "https://fly.io/user/personal_access_tokens" },
};

/** The service did not confirm the end of a login. The row of its account is gone, so the page says it. */
export const loginNotEnded = writable<LoginKind | null>(null);
export const sayLoginNotEnded = (service: string): void => loginNotEnded.set(LOGINS[service] ?? null);
