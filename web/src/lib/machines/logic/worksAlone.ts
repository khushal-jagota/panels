import type { CopiedLogin, WorksAlone } from "../../../../../server/machines/contracts";
import { onDeviceClock } from "../../serverClock";

const moment = (serverTime: number) => new Date(onDeviceClock(serverTime))
  .toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export const worksAloneText = ({ since_ms, until_ms }: WorksAlone): string =>
  `Away since ${moment(since_ms)}. It can work with a copy of your connections until ${moment(until_ms)}.`;

export const loginNames = (logins: readonly CopiedLogin[]): string =>
  logins.map(({ service_name, account_name }) => account_name ? `${service_name} (${account_name})` : service_name).join(", ");
