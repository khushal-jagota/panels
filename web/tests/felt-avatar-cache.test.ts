// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { deflateSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarPose, AvatarRole, FeltLook } from "../src/lib/avatars/felt";

const EDGE = 344;
const DEFLATED_TILE = deflateSync(new Uint8Array(4 * EDGE * EDGE));

interface FakeContext {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineJoin: string;
  lineCap: string;
  globalAlpha: number;
  imageSmoothingQuality: string;
  clearRect: ReturnType<typeof vi.fn>;
  drawImage: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  translate: ReturnType<typeof vi.fn>;
  scale: ReturnType<typeof vi.fn>;
  rotate: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  closePath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  rect: ReturnType<typeof vi.fn>;
  roundRect: ReturnType<typeof vi.fn>;
  ellipse: ReturnType<typeof vi.fn>;
  clip: ReturnType<typeof vi.fn>;
  fill: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
  putImageData: ReturnType<typeof vi.fn>;
  getImageData: ReturnType<typeof vi.fn>;
}

interface FakeCanvas {
  width: number;
  height: number;
  style: { filter: string };
  ctx: FakeContext;
  getContext: () => FakeContext;
}

function makeFakeCanvas(width = 0, height = 0): FakeCanvas {
  const ctx: FakeContext = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "miter",
    lineCap: "butt",
    globalAlpha: 1,
    imageSmoothingQuality: "low",
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    ellipse: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    putImageData: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4).fill(128),
    })),
  };
  return {
    width,
    height,
    style: { filter: "" },
    ctx,
    getContext: () => ctx,
  };
}

class FakeImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }
}

class FakePath2D {
  d?: string;
  constructor(d?: string) {
    this.d = d;
  }
  moveTo() {}
  lineTo() {}
}

describe("paintFelt resting-pose cache", () => {
  let createdCanvases: FakeCanvas[];

  beforeEach(() => {
    vi.resetModules();
    createdCanvases = [];

    vi.stubGlobal("ImageData", FakeImageData);
    vi.stubGlobal("Path2D", FakePath2D);
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: () => "#557799",
    }));
    vi.stubGlobal("document", {
      documentElement: {},
      createElement: (tag: string) => {
        if (tag !== "canvas") throw new Error(`Unexpected tag: ${tag}`);
        const c = makeFakeCanvas();
        createdCanvases.push(c);
        return c;
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(DEFLATED_TILE, { status: 200 })));
  });

  async function loadModule() {
    const mod = await import("../src/lib/avatars/felt");
    await mod.loadFelt(0);
    return mod;
  }

  it("caches resting-pose bitmaps and blits them in a single drawImage on cache hit", async () => {
    const { paintFelt, restingPose } = await loadModule();
    const look: FeltLook = { character: 0, eyes: 0, colour: 0 };

    const target1 = makeFakeCanvas(96, 96);
    expect(paintFelt(target1 as unknown as HTMLCanvasElement, 40, "settled", look)).toBe(true);

    expect(target1.ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(target1.ctx.clearRect).toHaveBeenCalledWith(0, 0, 96, 96);
    expect(target1.ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(target1.ctx.save).not.toHaveBeenCalled();

    const cachedBitmap = target1.ctx.drawImage.mock.calls[0][0] as FakeCanvas;
    expect(cachedBitmap.width).toBe(96);
    expect(cachedBitmap.height).toBe(96);
    expect(cachedBitmap.ctx.save).toHaveBeenCalled();
    expect(target1.ctx.drawImage).toHaveBeenCalledWith(cachedBitmap, 0, 0);

    const canvasCountAfterMiss = createdCanvases.length;

    const target2 = makeFakeCanvas(96, 96);
    expect(paintFelt(target2 as unknown as HTMLCanvasElement, 40, "settled", look, restingPose())).toBe(true);

    // Cache hit creates no new offscreen canvas and blits the exact same cached canvas.
    expect(createdCanvases.length).toBe(canvasCountAfterMiss);
    expect(target2.ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(target2.ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(target2.ctx.drawImage).toHaveBeenCalledWith(cachedBitmap, 0, 0);
    expect(target2.ctx.save).not.toHaveBeenCalled();
  });

  it("keys the cache by dimensions, px, role, look fields, and room, and preserves blackAndWhite filter", async () => {
    const { paintFelt } = await loadModule();
    await (await import("../src/lib/avatars/felt")).loadFelt(1);
    const base: FeltLook = { character: 0, eyes: 0, colour: 0 };

    const paintAndGetSource = (
      width: number,
      height: number,
      px: number,
      role: AvatarRole,
      look: FeltLook,
      room = 1,
    ) => {
      const target = makeFakeCanvas(width, height);
      paintFelt(target as unknown as HTMLCanvasElement, px, role, look, undefined, room);
      return { target, source: target.ctx.drawImage.mock.calls[0][0] as FakeCanvas };
    };

    const baseline = paintAndGetSource(96, 96, 40, "settled", base, 1);
    const variants = [
      paintAndGetSource(100, 96, 40, "settled", base, 1),
      paintAndGetSource(96, 100, 40, "settled", base, 1),
      paintAndGetSource(96, 96, 24, "settled", base, 1),
      paintAndGetSource(96, 96, 40, "sticker", base, 1),
      paintAndGetSource(96, 96, 40, "settled", { ...base, character: 1 }, 1),
      paintAndGetSource(96, 96, 40, "settled", { ...base, eyes: 2 }, 1),
      paintAndGetSource(96, 96, 40, "settled", { ...base, colour: 3 }, 1),
      paintAndGetSource(96, 96, 40, "settled", { ...base, blackAndWhite: true }, 1),
      paintAndGetSource(96, 96, 40, "settled", { ...base, markStep: "lit" }, 1),
      paintAndGetSource(96, 96, 40, "settled", { ...base, tone: "soft" }, 1),
      paintAndGetSource(96, 96, 40, "settled", base, 1.08),
    ];

    const seen = new Set<FakeCanvas>([baseline.source]);
    for (const variant of variants) {
      expect(seen.has(variant.source)).toBe(false);
      seen.add(variant.source);
    }

    // Verify grayscale filter is applied on both miss and hit for blackAndWhite.
    const bwMiss = variants[7];
    expect(bwMiss.target.style.filter).toBe("grayscale(1)");
    const bwHit = paintAndGetSource(96, 96, 40, "settled", { ...base, blackAndWhite: true }, 1);
    expect(bwHit.source).toBe(bwMiss.source);
    expect(bwHit.target.style.filter).toBe("grayscale(1)");

    // And cleared when painting a colour look onto a canvas that previously had grayscale.
    bwHit.target.ctx.drawImage.mockClear();
    paintFelt(bwHit.target as unknown as HTMLCanvasElement, 40, "settled", base, undefined, 1);
    expect(bwHit.target.style.filter).toBe("");
    expect(bwHit.target.ctx.drawImage).toHaveBeenCalledWith(baseline.source, 0, 0);
  });

  it("renders non-resting poses live without using the resting cache", async () => {
    const { paintFelt, restingPose } = await loadModule();
    const look: FeltLook = { character: 0, eyes: 1, colour: 0 };

    // Warm the layer cache with one resting paint first.
    const restingTarget = makeFakeCanvas(96, 96);
    paintFelt(restingTarget as unknown as HTMLCanvasElement, 40, "settled", look);
    const cachedBitmap = restingTarget.ctx.drawImage.mock.calls[0][0] as FakeCanvas;
    const canvasesBeforeLive = createdCanvases.length;

    const nonRestingPoses: AvatarPose[] = [
      { ...restingPose(), x: 0.25 },
      { ...restingPose(), y: -0.25 },
      { ...restingPose(), gx: 0.5 },
      { ...restingPose(), gy: -0.5 },
      { ...restingPose(), progress: 0.5 },
      { ...restingPose(), hit: 0.4 },
      { ...restingPose(), blink: 0.8 },
      { ...restingPose(), spin: 1.2 },
    ];

    for (const pose of nonRestingPoses) {
      const target = makeFakeCanvas(96, 96);
      expect(paintFelt(target as unknown as HTMLCanvasElement, 40, "settled", look, pose)).toBe(true);
      expect(target.ctx.save).toHaveBeenCalled();
      expect(target.ctx.restore).toHaveBeenCalled();
      expect(target.ctx.drawImage).not.toHaveBeenCalledWith(cachedBitmap, 0, 0);
    }

    // No additional offscreen resting-cache canvases were created.
    expect(createdCanvases.length).toBe(canvasesBeforeLive);
  });

  it("evicts the least-recently-used entry once the 128-entry resting cache is full", async () => {
    const { paintFelt } = await loadModule();
    const look: FeltLook = { character: 0, eyes: 0, colour: 0 };

    const sources: FakeCanvas[] = [];
    for (let i = 0; i < 128; i++) {
      const target = makeFakeCanvas(40 + i, 40 + i);
      paintFelt(target as unknown as HTMLCanvasElement, 40, "settled", look);
      sources.push(target.ctx.drawImage.mock.calls[0][0] as FakeCanvas);
    }

    // Touch entry 0 so entry 1 becomes least-recently-used.
    const touch0 = makeFakeCanvas(40, 40);
    paintFelt(touch0 as unknown as HTMLCanvasElement, 40, "settled", look);
    expect(touch0.ctx.drawImage).toHaveBeenCalledWith(sources[0], 0, 0);

    // Insert entry 128 — should evict entry 1, keeping entry 0.
    const entry128 = makeFakeCanvas(40 + 128, 40 + 128);
    paintFelt(entry128 as unknown as HTMLCanvasElement, 40, "settled", look);

    const check0 = makeFakeCanvas(40, 40);
    paintFelt(check0 as unknown as HTMLCanvasElement, 40, "settled", look);
    expect(check0.ctx.drawImage).toHaveBeenCalledWith(sources[0], 0, 0);

    const check1 = makeFakeCanvas(41, 41);
    paintFelt(check1 as unknown as HTMLCanvasElement, 40, "settled", look);
    expect(check1.ctx.drawImage.mock.calls[0][0]).not.toBe(sources[1]);
  });
});
