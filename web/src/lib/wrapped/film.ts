import { both, slab } from "./draw";

/** What the film needs from the hidden copy of the pages. */
export type Reel = { count: number; seconds: (page: number) => number; paint: (page: number, at: number, onto: HTMLCanvasElement) => void };
const WIDE = 1080, HIGH = 1920, RATE = 30, SLIDE = .45, MOST_HELD = 60, NO_ANSWER_MS = 150, STOPPED_MS = 20_000;
// In its other mode, the encoder of Safari on a Mac takes pictures and gives none back.
const FORM = { latencyMode: "realtime", codec: "avc1.640028", width: WIDE, height: HIGH, bitrate: 5_000_000, framerate: RATE } as const;
export const canFilm = async () => typeof VideoEncoder !== "undefined" && (await VideoEncoder.isConfigSupported(FORM).catch(() => ({ supported: false }))).supported === true;

/** Makes an MP4 of all pages, one picture after the other. It runs in this browser and sends nothing. */
export async function film(reel: Reel, shown: HTMLCanvasElement, progress: (part: number) => void, stopped: () => boolean): Promise<Blob | null> {
  shown.width = WIDE; shown.height = HIGH; const p = shown.getContext("2d", { alpha: false })!, [one, two] = [slab(WIDE, HIGH), slab(WIDE, HIGH)];
  const parts: { data: Uint8Array<ArrayBuffer>; key: boolean; at: number }[] = []; let setup: Uint8Array<ArrayBuffer> | null = null, broken: Error | null = null;
  const encoder = new VideoEncoder({ error: (error) => { broken = error; }, output: (chunk, about) => {
    const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); parts.push({ data, key: chunk.type === "key", at: Math.round(chunk.timestamp * RATE / 1e6) });
    const found = about?.decoderConfig?.description; if (found) setup = ArrayBuffer.isView(found) ? new Uint8Array(found.buffer.slice(found.byteOffset, found.byteOffset + found.byteLength) as ArrayBuffer) : new Uint8Array((found as ArrayBuffer).slice(0));
  } });
  encoder.configure({ ...FORM, avc: { format: "avc" } });
  // A timer waits a full second when the tab is hidden. A message does not.
  const line = new MessageChannel(), rest = () => new Promise<void>((done) => { line.port1.onmessage = () => done(); line.port2.postMessage(0); });
  // An encoder can hold some pictures until it gets more. So the number that may wait grows when it is silent.
  let may_wait = 6, given = 0, heard = performance.now();
  const silent = () => { if (parts.length > given) { given = parts.length; heard = performance.now(); } return performance.now() - heard; };
  async function room() {
    for (;;) {
      await rest(); if (broken || stopped()) return; const silence = silent(), held = encoder.encodeQueueSize; if (held <= may_wait) return;
      if (may_wait < MOST_HELD && silence > NO_ANSWER_MS) { may_wait = held + 2; return; }
      if (silence > STOPPED_MS) throw new Error("The encoder stopped");
    }
  }
  async function finish() {
    let done = false; heard = performance.now(); const end = encoder.flush().then(() => { done = true; });
    const watch = (async () => { while (!done) { await new Promise((next) => setTimeout(next, 500)); if (silent() > STOPPED_MS && !done) throw new Error("The encoder did not finish"); } })(); await Promise.race([end, watch]);
  }
  const lengths = Array.from({ length: reel.count }, (_, i) => Math.round(reel.seconds(i) * RATE)), all = lengths.reduce((sum, n) => sum + n, 0); let n = 0;
  try {
    for (let page = 0; page < reel.count; page++) for (let k = 0; k < lengths[page]; k++, n++) {
      if (stopped()) return null; if (broken) throw broken;
      const at = k / RATE, slide = page && at < SLIDE ? both(at / SLIDE) : 1; reel.paint(page, Math.max(0, at - (page ? SLIDE * .6 : 0)), one);
      if (slide < 1) p.drawImage(two, -.28 * slide * WIDE, 0); p.drawImage(one, (1 - slide) * WIDE, 0);
      if (k === lengths[page] - 1) two.getContext("2d")!.drawImage(one, 0, 0);
      const frame = new VideoFrame(shown, { timestamp: Math.round(n * 1e6 / RATE), duration: Math.round(1e6 / RATE) }); encoder.encode(frame, { keyFrame: n % (RATE * 2) === 0 }); frame.close();
      if (n % 6 === 0) progress(n / all); await room();
    }
    await finish(); if (broken) throw broken; if (!setup) throw new Error("The browser gave no setup for the video"); if (parts.length < all * .99) throw new Error(`The encoder left out ${all - parts.length} pictures`); return mp4(parts, setup);
  } finally { if (encoder.state !== "closed") encoder.close(); line.port1.close(); }
}

/** The smallest MP4 file that holds one silent H.264 picture track. */
function mp4(parts: { data: Uint8Array<ArrayBuffer>; key: boolean; at: number }[], setup: Uint8Array<ArrayBuffer>): Blob {
  const u32 = (...list: number[]) => list.flatMap((v) => [v >>> 24, v >>> 16 & 255, v >>> 8 & 255, v & 255]), u16 = (...list: number[]) => list.flatMap((v) => [v >>> 8 & 255, v & 255]), text = (word: string) => [...word].map((c) => c.charCodeAt(0));
  const join = (list: ArrayLike<number>[]) => { const made = new Uint8Array(list.reduce((sum, one) => sum + one.length, 0)); let at = 0; for (const one of list) { made.set(one, at); at += one.length; } return made; };
  const box = (name: string, ...inside: ArrayLike<number>[]) => { const body = join(inside); return join([u32(body.length + 8), text(name), body]); };
  const n = parts.length, unit = 1000, step = 15360 / RATE, long = Math.round(n / RATE * unit), square = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000), late = parts.map((one, i) => one.at - i), back = -Math.min(0, ...late);
  const moov = (start: number) => box("moov", box("mvhd", u32(0, 0, 0, unit, long, 0x10000), u16(0x100, 0), u32(0, 0), square, u32(0, 0, 0, 0, 0, 0, 2)),
    box("trak", box("tkhd", u32(3, 0, 0, 1, 0, long, 0, 0), u16(0, 0, 0, 0), square, u32(WIDE << 16, HIGH << 16)),
      ...(back ? [box("edts", box("elst", u32(0, 1, long, back * step, 0x10000)))] : []),
      box("mdia", box("mdhd", u32(0, 0, 0, 15360, n * step), u16(0x55c4, 0)), box("hdlr", u32(0, 0), text("vide"), u32(0, 0, 0), text("Video"), [0]),
        box("minf", box("vmhd", u32(1, 0, 0)), box("dinf", box("dref", u32(0, 1), box("url ", u32(1)))), box("stbl",
          box("stsd", u32(0, 1), box("avc1", u32(0), u16(0, 1), u32(0, 0, 0, 0), u16(WIDE, HIGH), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(0x18, 0xffff), box("avcC", setup))),
          box("stts", u32(0, 1, n, step)), box("stss", u32(0, parts.filter((one) => one.key).length, ...parts.flatMap((one, i) => one.key ? [i + 1] : []))),
          ...(late.some(Boolean) ? [box("ctts", u32(0, n, ...late.flatMap((by) => [1, (by + back) * step])))] : []),
          box("stsc", u32(0, 1, 1, n, 1)), box("stsz", u32(0, 0, n, ...parts.map((one) => one.data.length))), box("stco", u32(0, 1, start)))))));
  const head = box("ftyp", text("isom"), u32(512), text("isomiso2avc1mp41")), size = parts.reduce((sum, one) => sum + one.data.length, 0), start = head.length + moov(0).length + 8;
  return new Blob([head, moov(start), new Uint8Array([...u32(size + 8), ...text("mdat")]), ...parts.map((one) => one.data)], { type: "video/mp4" });
}
