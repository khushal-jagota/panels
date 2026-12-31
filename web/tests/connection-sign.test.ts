/**
 * Risk: A short drop faded the window and put up the sign, and a send while down said it may not
 * have arrived though nothing left. The error of a read stayed after the connection returned.
 */

import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { connectionStatus } from "../src/lib/liveSocket";
import { CONNECTION_SIGN_DELAY_MS, isRegularStaffUnreachable, isPastUnreachable, pressOnce, reachRegularStaff, shownConnection } from "../src/lib/connectionSign";
import { connectionNow, isRepeatedRead, repeatOnReturn } from "../src/lib/repeatedReads";

beforeEach(() => { vi.useFakeTimers(); connectionStatus.set("connected"); });
afterEach(() => { connectionStatus.set("connected"); vi.useRealTimers(); });

describe("the connection sign and a send through one drop", () => {
  it("waits through a short drop, shows a longer one after the delay, and stops sends with a note that stays in its drop", async () => {
    await expect(reachRegularStaff("Not sent.")).resolves.toBeUndefined();

    // A send pressed twice while it waits for the connection still goes only once.
    connectionStatus.set("unreachable");
    let sends = 0;
    const first = pressOnce("send-again:m1", async () => { await reachRegularStaff("Not sent."); sends += 1; })
      .catch((problem: Error) => problem.message);
    let secondWent: boolean | undefined;
    const second = pressOnce("send-again:m1", async () => { await reachRegularStaff("Not sent."); sends += 1; })
      .then(went => { secondWent = went; });
    await Promise.resolve(); await Promise.resolve();
    expect(secondWent).toBe(false);
    vi.advanceTimersByTime(2_000);
    await Promise.resolve();
    expect(sends).toBe(0);
    expect(get(shownConnection)).toBe("connected");
    connectionStatus.set("connected");
    expect(await first).toBe(true);
    await second;
    expect(sends).toBe(1);

    connectionStatus.set("unreachable");
    let stopped: unknown;
    const waiting = reachRegularStaff("Not sent.").catch(error => { stopped = error; });
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS - 1);
    expect(get(shownConnection)).toBe("connected");
    vi.advanceTimersByTime(1);
    expect(get(shownConnection)).toBe("unreachable");

    await Promise.resolve(); await Promise.resolve();
    expect(isRegularStaffUnreachable(stopped) && stopped.message).toBe("Not sent.");
    await waiting;
    const note = await reachRegularStaff("Not done.").catch(error => error);
    expect(isRegularStaffUnreachable(note) && note.message).toBe("Not done.");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(false);

    const read = new TypeError("Failed to fetch"), press = new TypeError("Failed to fetch"), refusal = new Error("Not found.");
    let reads = 0;
    for (const problem of [read, refusal]) repeatOnReturn(problem, () => { reads += 1; });
    expect([read, press, refusal].map(problem => isRepeatedRead(problem, get(connectionNow)))).toEqual([true, false, false]);

    connectionStatus.set("connected");
    expect(reads).toBe(1);
    expect(isRepeatedRead(read, get(connectionNow))).toBe(true);
    const later = new TypeError("Failed to fetch");
    repeatOnReturn(later, () => {});
    expect(isRepeatedRead(later, get(connectionNow))).toBe(false);
    expect(get(shownConnection)).toBe("connected");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(true);

    connectionStatus.set("unreachable");
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS);
    expect(get(shownConnection)).toBe("unreachable");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(true);
  });
});
