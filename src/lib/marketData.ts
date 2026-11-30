import type { DataSource, MarketSeries, OpenMarketPrint, SeriesPoint, SeriesSpec, TimeRange } from "../types";
import { fetchOfficialJson, filterOfficialByRange } from "./officialYields";
import { filterPointsByRange, sampleRangeKey, yahooParams } from "./ranges";
import { cleanMarketPoints, pickSaneLast } from "./seriesHygiene";

type YahooChartResponse = {
  chart?: {
    result?: Array<{
      meta?: {
        currency?: string;
        symbol?: string;
        shortName?: string;
        regularMarketPrice?: number;
        regularMarketTime?: number;
        chartPreviousClose?: number;
      };
      timestamp?: number[];
      indicators?: { quote?: Array<{ close?: Array<number | null> }> };
    }>;
    error?: { description?: string } | null;
  };
};

type SampleFile = {
  symbol: string;
  fetchedAt: string;
  ranges: Record<
    string,
    {
      interval: string;
      currency?: string;
      shortName?: string;
      regularMarketPrice?: number;
      regularMarketTime?: number;
      points: SeriesPoint[];
    }
  >;
};

/** FX and other Yahoo prints that have not ticked in this long are marked stale. */
const STALE_AFTER_MS = 48 * 60 * 60 * 1000;

const sampleCache = new Map<string, Promise<SampleFile>>();

function parseYahoo(json: YahooChartResponse, symbol: string): {
  points: SeriesPoint[];
  currency?: string;
  last?: number;
  shortName?: string;
  quoteTime?: number;
} {
  const result = json.chart?.result?.[0];
  if (!result) {
    throw new Error(json.chart?.error?.description || `No Yahoo chart data for ${symbol}`);
  }
  const timestamps = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const points: SeriesPoint[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = closes[i];
    if (close == null || !Number.isFinite(close)) continue;
    points.push({ t: timestamps[i] * 1000, v: close });
  }
  const lastFromMeta = result.meta?.regularMarketPrice;
  const last = lastFromMeta ?? points[points.length - 1]?.v;
  const metaTime = result.meta?.regularMarketTime;
  const quoteTime =
    metaTime != null && Number.isFinite(metaTime) && metaTime > 0
      ? metaTime * 1000
      : points[points.length - 1]?.t;
  return {
    points,
    currency: result.meta?.currency,
    last,
    shortName: result.meta?.shortName,
    quoteTime,
  };
}

function joinNotes(...parts: Array<string | undefined>): string | undefined {
  const text = parts.filter(Boolean).join(" ");
  return text || undefined;
}

function applyYahooHygiene(
  spec: SeriesSpec,
  rawPoints: SeriesPoint[],
  rawLast: number | undefined,
): { points: SeriesPoint[]; last?: number; note?: string } {
  const hygiene = cleanMarketPoints(rawPoints);
  return {
    points: hygiene.points,
    last: pickSaneLast(rawLast, hygiene.points),
    note: joinNotes(spec.note, hygiene.conventionNote, hygiene.outlierNote),
  };
}

function isStale(quoteTime: number | undefined, now = Date.now()): boolean {
  if (quoteTime == null || !Number.isFinite(quoteTime)) return false;
  return now - quoteTime > STALE_AFTER_MS;
}

function snapshotQuoteTime(fetchedAt: string, points: SeriesPoint[]): number | undefined {
  const parsed = Date.parse(fetchedAt);
  if (Number.isFinite(parsed)) return parsed;
  return points[points.length - 1]?.t;
}

function openMarketUrls(): string[] {
  const urls: string[] = [];
  const raw = import.meta.env.VITE_YAHOO_PROXY_BASE?.trim();
  if (raw) {
    urls.push(`${raw.replace(/\/+$/, "")}/api/irr-open-market`);
  }
  urls.push("/api/irr-open-market");
  return urls;
}

async function loadOpenMarketPrint(signal: AbortSignal): Promise<OpenMarketPrint> {
  const fallback: OpenMarketPrint = {
    label: "Open market (street)",
    unit: "IRR / $1",
    sourceLabel: "Open-market USD/IRR",
    footnote: "1 toman = 10 rials. No live street print was fetched; the Yahoo series above is official / CBI-style.",
    unavailableNote:
      "Open-market (street) rate unavailable from Bonbast or TGJU. Not fabricating a value. Yahoo IRR=X is the official / CBI-style print.",
  };
  let lastError = fallback.unavailableNote;
  for (const url of openMarketUrls()) {
    try {
      const res = await fetch(url, { signal, headers: { Accept: "application/json" } });
      const json = (await res.json()) as {
        ok?: boolean;
        rials?: number;
        toman?: number;
        sourceLabel?: string;
        footnote?: string;
        asOf?: string;
        error?: string;
      };
      if (json?.ok && json.rials != null && Number.isFinite(json.rials)) {
        return {
          label: "Open market (street)",
          last: json.rials,
          unit: "IRR / $1",
          sourceLabel: json.sourceLabel ?? "Open-market USD/IRR",
          footnote: json.footnote ?? "1 toman = 10 rials.",
          toman: json.toman,
          asOf: json.asOf,
        };
      }
      if (typeof json?.error === "string" && json.error.trim()) lastError = json.error;
      else if (!res.ok) lastError = `${res.status} ${res.statusText}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
    }
  }
  return { ...fallback, unavailableNote: lastError };
}

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, {
    signal,
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText}`);
  }
  return res.json();
}

/** Strip trailing slashes; accept either origin or origin + /api/yahoo. */
function yahooProxyPrefixFromEnv(): string | undefined {
  const raw = import.meta.env.VITE_YAHOO_PROXY_BASE?.trim();
  if (!raw) return undefined;
  const base = raw.replace(/\/+$/, "");
  if (/\/api\/yahoo$/i.test(base)) return base;
  return `${base}/api/yahoo`;
}

function yahooLiveUrls(symbol: string, query: string): string[] {
  const encoded = encodeURIComponent(symbol);
  const pathAndQuery = `/v8/finance/chart/${encoded}?${query}`;
  const urls: string[] = [];
  const configured = yahooProxyPrefixFromEnv();
  if (configured) {
    urls.push(`${configured}${pathAndQuery}`);
  } else {
    // Vite dev/preview proxy, or Vercel same-origin serverless `/api/yahoo`
    urls.push(`/api/yahoo${pathAndQuery}`);
  }
  urls.push(`https://query1.finance.yahoo.com${pathAndQuery}`);
  return urls;
}

async function fetchYahooQuery(
  symbol: string,
  query: string,
  signal: AbortSignal,
): Promise<ReturnType<typeof parseYahoo>> {
  const urls = yahooLiveUrls(symbol, query);
  let lastError: unknown;
  for (const url of urls) {
    try {
      const json = (await fetchJson(url, signal)) as YahooChartResponse;
      return parseYahoo(json, symbol);
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : "";
      // A 404 means Yahoo has no chart for this ticker; do not overwrite that with a later CORS miss.
      if (/^404\b/.test(msg)) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Yahoo live fetch failed");
}

function fetchYahooLive(
  symbol: string,
  range: TimeRange,
  signal: AbortSignal,
): Promise<ReturnType<typeof parseYahoo>> {
  const { range: yahooRange, interval } = yahooParams(range);
  return fetchYahooQuery(symbol, `range=${yahooRange}&interval=${interval}&includePrePost=false`, signal);
}

/**
 * On weekends and holidays Yahoo answers range=1d with HTTP 200 but zero bars,
 * so the last real session is recovered from a 5d window at the same interval.
 */
function fetchYahooLastSession(
  symbol: string,
  signal: AbortSignal,
): Promise<ReturnType<typeof parseYahoo>> {
  return fetchYahooQuery(symbol, "range=5d&interval=5m&includePrePost=false", signal);
}

/**
 * Last-resort live path for the 1D range: slice the most recent 24 hours of
 * trading out of the 5d series. Returns null when the symbol genuinely has no
 * recent bars, so the caller can still fall back to the labeled sample.
 */
async function recoverLastSession(
  symbol: string,
  signal: AbortSignal,
): Promise<{ points: SeriesPoint[]; currency?: string } | null> {
  try {
    const wide = await fetchYahooLastSession(symbol, signal);
    const points = filterPointsByRange(wide.points, "1D");
    if (points.length < 2) return null;
    return { points, currency: wide.currency };
  } catch {
    return null;
  }
}

function loadSampleFile(file: string): Promise<SampleFile> {
  const existing = sampleCache.get(file);
  if (existing) return existing;
  const pending = fetch(`${import.meta.env.BASE_URL}sample-data/${file}`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`Sample ${file} missing (${res.status})`);
      return (await res.json()) as SampleFile;
    })
    .catch((err) => {
      sampleCache.delete(file);
      throw err;
    });
  sampleCache.set(file, pending);
  return pending;
}

function fromSampleFile(
  file: SampleFile,
  range: TimeRange,
): { points: SeriesPoint[]; currency?: string; last?: number; interval?: string; fetchedAt: string } {
  const key = sampleRangeKey(range);
  const bucket = file.ranges[key] ?? file.ranges["1y"];
  if (!bucket) {
    throw new Error(`Sample has no series for ${file.symbol}`);
  }
  let points = bucket.points ?? [];
  if (key === "1y") {
    points = filterPointsByRange(points, range);
  }
  if (points.length < 2 && file.ranges["1y"]?.points) {
    points = filterPointsByRange(file.ranges["1y"].points, range);
  }
  return {
    points,
    currency: bucket.currency,
    last: bucket.regularMarketPrice ?? points[points.length - 1]?.v,
    interval: bucket.interval,
    fetchedAt: file.fetchedAt,
  };
}

function officialSourceLabel(spec: SeriesSpec, live: boolean): string {
  const id = spec.seriesId ?? spec.symbol;
  const source = spec.sourceName ?? (spec.provider === "tesouro" ? "Tesouro Direto" : "FRED");
  const asOf = spec.asOfConvention ? ` · ${spec.asOfConvention}` : "";
  if (live) return `${source} ${id}${asOf}`;
  return `Cached ${source} snapshot (${id})${asOf}`;
}

async function loadOfficialSeries(
  spec: SeriesSpec,
  range: TimeRange,
  signal: AbortSignal,
): Promise<MarketSeries> {
  const frequency = spec.frequency ?? (spec.provider === "tesouro" ? "daily" : "monthly");
  const interval = frequency === "monthly" ? "monthly" : "1d";
  const path =
    spec.provider === "tesouro"
      ? "/api/tesouro/ntnf-10y"
      : `/api/fred/series/${encodeURIComponent(spec.seriesId ?? spec.symbol)}`;
  let liveError: string | undefined;

  try {
    const live = await fetchOfficialJson(path, signal);
    const points = filterOfficialByRange(live.observations ?? [], range, frequency);
    if (points.length >= 1) {
      return {
        symbol: spec.seriesId ?? spec.symbol,
        title: spec.title,
        unit: spec.unit,
        points,
        last: points[points.length - 1]?.v,
        source: "live" satisfies DataSource,
        sourceLabel: officialSourceLabel(spec, true),
        note: spec.note,
        fetchedAt: new Date().toISOString(),
        interval,
      };
    }
    liveError = "Live payload had too few points in this window";
  } catch (err) {
    liveError = err instanceof Error ? err.message : "Live fetch failed";
  }

  if (!spec.sampleFile) {
    throw new Error(liveError || `No official series for ${spec.seriesId ?? spec.symbol}`);
  }

  const file = await loadSampleFile(spec.sampleFile);
  const bucket = file.ranges["1y"] ?? file.ranges["5d"] ?? file.ranges["1d"];
  const points = filterOfficialByRange(bucket?.points ?? [], range, frequency);
  if (points.length < 1) {
    throw new Error(liveError || `No sample points for ${spec.seriesId ?? spec.symbol}`);
  }

  return {
    symbol: spec.seriesId ?? spec.symbol,
    title: spec.title,
    unit: spec.unit,
    currency: bucket?.currency,
    points,
    last: points[points.length - 1]?.v ?? bucket?.regularMarketPrice,
    source: "sample",
    sourceLabel: officialSourceLabel(spec, false),
    note: [
      spec.note,
      liveError
        ? `Live feed unavailable (${liveError}). Showing labeled sample snapshot.`
        : "Showing labeled sample snapshot.",
    ]
      .filter(Boolean)
      .join(" "),
    fetchedAt: file.fetchedAt,
    interval: bucket?.interval ?? interval,
  };
}

export async function loadMarketSeries(
  spec: SeriesSpec,
  range: TimeRange,
  signal: AbortSignal,
): Promise<MarketSeries> {
  if (spec.unavailableReason && spec.provider !== "fred" && spec.provider !== "tesouro") {
    throw new Error(spec.unavailableReason);
  }
  if (spec.provider === "fred" || spec.provider === "tesouro") {
    return loadOfficialSeries(spec, range, signal);
  }

  const { interval } = yahooParams(range);
  let liveError: string | undefined;
  const lastLabel = spec.openMarket === "irr-street" ? "Official / CBI-style" : undefined;
  const openMarketPromise =
    spec.openMarket === "irr-street" ? loadOpenMarketPrint(signal) : Promise.resolve(undefined);

  try {
    const live = await fetchYahooLive(spec.symbol, range, signal);
    const cleaned = applyYahooHygiene(spec, live.points, live.last);
    let points = cleaned.points;
    let last = cleaned.last;
    let note = cleaned.note;
    let quotePrint: MarketSeries["quotePrint"];
    const quoteTime = live.quoteTime ?? points[points.length - 1]?.t;
    const openMarket = await openMarketPromise;

    if (spec.quoteSymbol) {
      try {
        const quote = await fetchYahooLive(spec.quoteSymbol, "1D", signal);
        if (quote.last != null) {
          quotePrint = {
            label: "S&P IPSA last",
            last: quote.last,
            currency: quote.currency,
          };
        }
      } catch {
        /* quote is best-effort */
      }
    }

    if (points.length >= 2) {
      return {
        symbol: spec.symbol,
        title: spec.title,
        unit: spec.unit,
        currency: live.currency,
        points,
        last,
        lastLabel,
        source: "live" satisfies DataSource,
        sourceLabel: `Yahoo Finance ${spec.symbol}`,
        note,
        fetchedAt: new Date().toISOString(),
        quoteTime,
        quoteTimeSource: "yahoo",
        stale: isStale(quoteTime),
        interval,
        quotePrint,
        openMarket,
      };
    }

    if (range === "1D") {
      const recovered = await recoverLastSession(spec.symbol, signal);
      if (recovered) {
        const recoveredClean = applyYahooHygiene(spec, recovered.points, recovered.points[recovered.points.length - 1]?.v);
        return {
          symbol: spec.symbol,
          title: spec.title,
          unit: spec.unit,
          currency: recovered.currency ?? live.currency,
          points: recoveredClean.points,
          last: recoveredClean.last,
          lastLabel,
          source: "live" satisfies DataSource,
          sourceLabel: `Yahoo Finance ${spec.symbol}`,
          note: joinNotes(
            recoveredClean.note,
            "Market closed — Yahoo's 1d window returned no bars, so the chart shows the last 24 hours of trading from the live 5d series.",
          ),
          fetchedAt: new Date().toISOString(),
          quoteTime,
          quoteTimeSource: "yahoo",
          stale: isStale(quoteTime),
          interval: "5m",
          quotePrint,
          openMarket,
        };
      }
    }
    liveError = "Live payload had too few points";
  } catch (err) {
    liveError = err instanceof Error ? err.message : "Live fetch failed";
  }

  if (!spec.sampleFile) {
    throw new Error(liveError || `No Yahoo chart series for ${spec.symbol}`);
  }

  const sample = fromSampleFile(await loadSampleFile(spec.sampleFile), range);
  if (sample.points.length < 1) {
    throw new Error(liveError || `No data for ${spec.symbol}`);
  }

  const cleanedSample = applyYahooHygiene(spec, sample.points, sample.last);
  const quoteTime = snapshotQuoteTime(sample.fetchedAt, cleanedSample.points);
  const openMarket = await openMarketPromise;

  return {
    symbol: spec.symbol,
    title: spec.title,
    unit: spec.unit,
    currency: sample.currency,
    points: cleanedSample.points,
    last: cleanedSample.last,
    lastLabel,
    source: "sample",
    sourceLabel: `Cached Yahoo snapshot (${spec.symbol})`,
    note: joinNotes(
      cleanedSample.note,
      liveError
        ? `Live feed unavailable (${liveError}). Showing labeled sample snapshot.`
        : "Showing labeled sample snapshot.",
    ),
    fetchedAt: sample.fetchedAt,
    quoteTime,
    quoteTimeSource: "snapshot",
    stale: isStale(quoteTime),
    interval: sample.interval ?? interval,
    openMarket,
  };
}
