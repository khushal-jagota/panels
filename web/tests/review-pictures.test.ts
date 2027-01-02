// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AvatarsResponse } from "../../server/managers/contracts";

const feltMocks = vi.hoisted(() => ({
  loadFelt: vi.fn(async (_character: unknown) => {}),
  paintFelt: vi.fn((_el: HTMLCanvasElement) => true),
}));

vi.mock("../src/lib/avatars/felt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/avatars/felt")>();
  return {
    ...actual,
    loadFelt: feltMocks.loadFelt,
    paintFelt: feltMocks.paintFelt,
  };
});

import ReviewFinalSquare from "../src/components/ReviewFinalSquare.svelte";
import { staffFaces } from "../src/lib/reviewPage/facts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  feltMocks.loadFelt.mockReset();
  feltMocks.loadFelt.mockResolvedValue(undefined);
  feltMocks.paintFelt.mockReset();
  feltMocks.paintFelt.mockReturnValue(true);
  document.body.innerHTML = "";
});

describe("ReviewFinalSquare grain generation", () => {
  it("defers grain off mount, encodes asynchronously via toBlob, and caches across remounts", async () => {
    const idleQueue: (() => void)[] = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => {
      idleQueue.push(cb);
      return idleQueue.length;
    });
    vi.stubGlobal("cancelIdleCallback", vi.fn());

    const fakeContext = {
      createImageData: (width: number, height: number) => ({
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
      }),
      putImageData: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      stroke: vi.fn(),
      globalAlpha: 1,
      strokeStyle: "",
      lineWidth: 1,
    };
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(fakeContext as unknown as CanvasRenderingContext2D);
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL");
    let blobSeq = 0;
    const toBlob = vi.fn((callback: BlobCallback) => {
      queueMicrotask(() => callback(new Blob(["grain"], { type: "image/png" })));
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      value: toBlob,
      configurable: true,
      writable: true,
    });
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => `blob:grain-${++blobSeq}`);

    const first = mount(ReviewFinalSquare, {
      target: document.body,
      props: { avatars: undefined, finalPage: null },
    });
    flushSync();

    const firstSquare = document.querySelector<HTMLElement>(".final-square")!;
    expect(firstSquare).toBeTruthy();
    // Mount must not block synchronously with canvas work or PNG encoding.
    expect(getContext).not.toHaveBeenCalled();
    expect(toDataURL).not.toHaveBeenCalled();
    expect(toBlob).not.toHaveBeenCalled();
    expect(idleQueue).toHaveLength(1);

    // Run the deferred idle callback and let async toBlob resolve.
    idleQueue.shift()!();
    await expect.poll(() => firstSquare.style.getPropertyValue("--final-square-grain-dark")).toBe("url(blob:grain-1)");
    expect(firstSquare.style.getPropertyValue("--final-square-grain-light")).toBe("url(blob:grain-2)");
    expect(toDataURL).not.toHaveBeenCalled();
    expect(toBlob).toHaveBeenCalledTimes(2);
    expect(createObjectURL).toHaveBeenCalledTimes(2);

    await unmount(first);

    // Remounting applies the cached URLs immediately without touching canvas again.
    const second = mount(ReviewFinalSquare, {
      target: document.body,
      props: { avatars: undefined, finalPage: null },
    });
    flushSync();

    const secondSquare = document.querySelector<HTMLElement>(".final-square")!;
    expect(secondSquare.style.getPropertyValue("--final-square-grain-dark")).toBe("url(blob:grain-1)");
    expect(secondSquare.style.getPropertyValue("--final-square-grain-light")).toBe("url(blob:grain-2)");
    expect(toBlob).toHaveBeenCalledTimes(2);
    expect(idleQueue).toHaveLength(0);

    await unmount(second);
  });
});

describe("staffFaces portrait caching", () => {
  const avatarData: AvatarsResponse = {
    chief: {
      avatar: { character: "wizard", eyes: "deadpan" },
      avatar_default: { character: "wizard", eyes: "deadpan" },
      colour: "colour-gold",
      colour_default: "colour-gold",
    },
    managers: [
      {
        id: "m1",
        avatar: { character: "owl", eyes: "round" },
        avatar_default: { character: "owl", eyes: "round" },
        colour: "colour-5",
        colour_default: "colour-5",
        black_and_white: false,
        settled: false,
      },
      {
        id: "m2",
        avatar: { character: "ghost", eyes: "joy" },
        avatar_default: { character: "ghost", eyes: "joy" },
        colour: "colour-6",
        colour_default: "colour-6",
        black_and_white: false,
        settled: false,
      },
    ],
  };

  it("reuses rendered portraits across staffFaces instances and retries after failure", async () => {
    let encoded = 0;
    const toDataURL = vi
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockImplementation(() => `data:image/webp;base64,face-${++encoded}`);

    let firstResult: Record<string, string> | undefined;
    const first = staffFaces((drawn) => { firstResult = drawn; });
    first(avatarData, ["chief", "m1"]);
    await expect.poll(() => firstResult).toEqual({
      chief: "data:image/webp;base64,face-1",
      m1: "data:image/webp;base64,face-2",
    });
    expect(feltMocks.paintFelt).toHaveBeenCalledTimes(2);
    expect(toDataURL).toHaveBeenCalledTimes(2);

    // A new staffFaces instance (e.g., returning to #/review) reuses the cached portraits.
    let secondResult: Record<string, string> | undefined;
    const second = staffFaces((drawn) => { secondResult = drawn; });
    second(avatarData, ["chief", "m1"]);
    await expect.poll(() => secondResult).toEqual({
      chief: "data:image/webp;base64,face-1",
      m1: "data:image/webp;base64,face-2",
    });
    expect(feltMocks.paintFelt).toHaveBeenCalledTimes(2);
    expect(toDataURL).toHaveBeenCalledTimes(2);

    // Failed portrait loads are evicted so a later call retries and succeeds.
    feltMocks.loadFelt.mockRejectedValueOnce(new Error("network glitch"));
    let failedResult: Record<string, string> | undefined;
    const retryInstance = staffFaces((drawn) => { failedResult = drawn; });
    retryInstance(avatarData, ["m2"]);
    await expect.poll(() => failedResult).toEqual({ m2: "" });

    let recoveredResult: Record<string, string> | undefined;
    const nextInstance = staffFaces((drawn) => { recoveredResult = drawn; });
    nextInstance(avatarData, ["m2"]);
    await expect.poll(() => recoveredResult).toEqual({ m2: "data:image/webp;base64,face-3" });
    expect(feltMocks.paintFelt).toHaveBeenCalledTimes(3);
  });
});
