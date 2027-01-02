import type {
  ChartBlock,
  ChartPoint,
  ChartSeries,
} from "../../pageKit/contracts";
import type { ChatChartSpec } from "./contracts";

const POINT_KEYS = new Set(["label", "value"]);
const SERIES_KEYS = new Set(["name", "points"]);
const FORMAT_KEYS = new Set(["prefix", "suffix", "decimals"]);
const SPEC_KEYS = new Set([
  "kind",
  "title",
  "unit",
  "format",
  "stacked",
  "series",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  object: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

// Bound authored readings so chart spans and stacked totals cannot overflow.
function isReading(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= -Number.MAX_SAFE_INTEGER &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

function parsePoint(raw: unknown): ChartPoint | null {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, POINT_KEYS)) return null;
  if (typeof raw.label !== "string") return null;
  if (raw.value !== null && !isReading(raw.value)) return null;
  return { label: raw.label, value: raw.value };
}

function parseSeries(
  raw: unknown,
): Pick<ChartSeries, "name" | "points"> | null {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, SERIES_KEYS)) return null;
  if (typeof raw.name !== "string") return null;
  if (!Array.isArray(raw.points) || raw.points.length < 1) return null;
  const points: ChartPoint[] = [];
  const labels = new Set<string>();
  for (const item of raw.points) {
    const parsed = parsePoint(item);
    if (!parsed || labels.has(parsed.label)) return null;
    labels.add(parsed.label);
    points.push(parsed);
  }
  return { name: raw.name, points };
}

function parseFormat(raw: unknown): ChatChartSpec["format"] | null {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, FORMAT_KEYS)) return null;
  const format: NonNullable<ChatChartSpec["format"]> = {};
  if (raw.prefix !== undefined) {
    if (typeof raw.prefix !== "string") return null;
    format.prefix = raw.prefix;
  }
  if (raw.suffix !== undefined) {
    if (typeof raw.suffix !== "string") return null;
    format.suffix = raw.suffix;
  }
  if (raw.decimals !== undefined) {
    if (
      typeof raw.decimals !== "number" ||
      !Number.isInteger(raw.decimals) ||
      raw.decimals < 0 ||
      raw.decimals > 20
    ) {
      return null;
    }
    format.decimals = raw.decimals;
  }
  return format;
}

function parseSpec(raw: unknown): ChatChartSpec | null {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, SPEC_KEYS)) return null;
  if (raw.kind !== "bar" && raw.kind !== "line") return null;
  if (raw.title !== undefined && typeof raw.title !== "string") return null;
  if (raw.unit !== undefined && typeof raw.unit !== "string") return null;
  if (raw.stacked !== undefined && typeof raw.stacked !== "boolean")
    return null;
  if (raw.kind !== "bar" && raw.stacked !== undefined) return null;
  let format: ChatChartSpec["format"] | undefined;
  if (raw.format !== undefined) {
    const parsedFormat = parseFormat(raw.format);
    if (parsedFormat === null) return null;
    format = parsedFormat;
  }
  if (!Array.isArray(raw.series) || raw.series.length < 1) return null;
  const series: ChatChartSpec["series"] = [];
  for (const item of raw.series) {
    const parsedSeries = parseSeries(item);
    if (!parsedSeries) return null;
    series.push(parsedSeries);
  }
  return {
    kind: raw.kind,
    ...(raw.title !== undefined ? { title: raw.title } : {}),
    ...(raw.unit !== undefined ? { unit: raw.unit } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(raw.stacked !== undefined ? { stacked: raw.stacked } : {}),
    series,
  };
}

export function parseChatChart(source: string): ChartBlock | null {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return null;
  }
  const spec = parseSpec(raw);
  if (!spec) return null;
  return {
    ...spec,
    type: "chart",
    id: "chat-chart",
    placement: "primary",
    series: spec.series.map((item, index) => ({
      ...item,
      key: index === 0 ? "actual" : `inline-${index}`,
    })),
  };
}
