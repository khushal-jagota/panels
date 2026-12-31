import type { TelegramState } from "../../../../server/boss_chat/telegram/contracts";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";

const PATH = "/api/boss-chat/telegram";
/** Telegram gets 30 seconds to check the key. */
const CONNECT_LIMIT_MS = 40_000;

export const readBossInTelegram = (): Promise<TelegramState> => fetchJson(PATH);
export const connectBossInTelegram = (token: string): Promise<TelegramState> =>
  mutateJson(PATH, { method: "POST", body: { token }, limitMs: CONNECT_LIMIT_MS });
export const disconnectBossInTelegram = (): Promise<TelegramState> => mutateJson(PATH, { method: "DELETE" });
