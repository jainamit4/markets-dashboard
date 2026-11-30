import type { SeriesPoint } from "../types";

/** Isolated Yahoo prints this many times away from the local median are dropped. */
export const SPIKE_FACTOR = 8;
/** Sustained median shift of this factor is treated as a quoting-convention break. */
export const BREAK_FACTOR = 8;
const BREAK_PERSIST = 5;
const SPIKE_RADIUS = 5;

export type HygieneResult = {
  points: SeriesPoint[];
  droppedOutliers: number;
  /** First timestamp kept after a sustained convention jump, if one was found. */
  conventionBreakAt?: number;
  conventionNote?: string;
  outlierNote?: string;
};

export function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function ratio(a: number, b: number): number {
  if (!(a > 0) || !(b > 0)) return Number.POSITIVE_INFINITY;
  return Math.max(a / b, b / a);
}

/**
 * Indexes of the first point of each sustained level shift (e.g. Yahoo IRR=X
 * jumping from ~42,000 to ~993,000 and staying there). Isolated spikes do not
 * count: the median of the next `persist` points must also be far from the prior median.
 */
export function findSustainedBreaks(
  points: SeriesPoint[],
  factor = BREAK_FACTOR,
  persist = BREAK_PERSIST,
): number[] {
  const breaks: number[] = [];
  if (points.length < persist * 2) return breaks;
  let i = persist;
  while (i <= points.length - persist) {
    const prev = median(points.slice(i - persist, i).map((p) => p.v));
    const next = median(points.slice(i, i + persist).map((p) => p.v));
    // i must itself be on the new scale; otherwise the forward median can flip
    // while i still sits on the last old-convention close.
    if (ratio(prev, next) >= factor && ratio(points[i].v, prev) >= factor) {
      breaks.push(i);
      i += persist;
      continue;
    }
    i += 1;
  }
  return breaks;
}

export function dropIsolatedSpikes(
  points: SeriesPoint[],
  factor = SPIKE_FACTOR,
  radius = SPIKE_RADIUS,
): { kept: SeriesPoint[]; dropped: number } {
  if (points.length < 3) return { kept: points, dropped: 0 };
  const kept: SeriesPoint[] = [];
  let dropped = 0;
  for (let i = 0; i < points.length; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(points.length, i + radius + 1);
    const neighbors: number[] = [];
    for (let j = lo; j < hi; j++) {
      if (j === i) continue;
      neighbors.push(points[j].v);
    }
    if (neighbors.length < 2) {
      kept.push(points[i]);
      continue;
    }
    const med = median(neighbors);
    if (ratio(points[i].v, med) >= factor) {
      dropped += 1;
      continue;
    }
    kept.push(points[i]);
  }
  return { kept, dropped };
}

function formatUtcDate(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Keep a single quoting convention (the latest) and drop isolated bad ticks.
 * Generic: not IRR-specific. Real daily moves of tens of percent are kept;
 * 8× one-off prints and sustained scale changes are not mixed into range %.
 */
export function cleanMarketPoints(points: SeriesPoint[]): HygieneResult {
  if (points.length < 3) {
    return { points, droppedOutliers: 0 };
  }

  const breaks = findSustainedBreaks(points);
  const lastBreakIdx = breaks.length > 0 ? breaks[breaks.length - 1] : 0;
  const regime = lastBreakIdx > 0 ? points.slice(lastBreakIdx) : points;
  const { kept, dropped } = dropIsolatedSpikes(regime);
  const cleaned = kept.length >= 2 ? kept : regime;

  const result: HygieneResult = {
    points: cleaned,
    droppedOutliers: dropped,
  };

  if (lastBreakIdx > 0) {
    result.conventionBreakAt = points[lastBreakIdx].t;
    result.conventionNote =
      `Chart and range % start at ${formatUtcDate(result.conventionBreakAt)} ` +
      `after a sustained Yahoo quoting-convention jump; earlier points on the old scale are omitted.`;
  }
  if (dropped > 0 && cleaned !== points) {
    result.outlierNote =
      `Dropped ${dropped} isolated Yahoo print${dropped === 1 ? "" : "s"} ` +
      `≥${SPIKE_FACTOR}× away from nearby closes (bad ticks).`;
  }
  return result;
}

/** Prefer the meta last print unless it itself looks like a bad tick vs cleaned history. */
export function pickSaneLast(metaLast: number | undefined, points: SeriesPoint[]): number | undefined {
  const tail = points[points.length - 1]?.v;
  if (metaLast == null || !Number.isFinite(metaLast)) return tail;
  if (tail == null || !Number.isFinite(tail)) return metaLast;
  if (ratio(metaLast, tail) >= SPIKE_FACTOR) return tail;
  return metaLast;
}
