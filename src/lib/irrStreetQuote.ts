/** Open-market USD/IRR in rials should sit well above the old 42,000 official peg. */
export const IRR_RIALS_MIN = 100_000;
export const IRR_RIALS_MAX = 80_000_000;

export const BONBAST_ORIGIN = "https://www.bonbast.com";
export const TGJU_PROFILE = "https://www.tgju.org/profile/price_dollar_rl";

export type IrrOpenMarketQuote = {
  ok: true;
  source: "bonbast" | "tgju";
  sourceUrl: string;
  sourceLabel: string;
  /** Street sell (or last) in rials per 1 USD. */
  rials: number;
  /** Same print in toman (1 toman = 10 rials). */
  toman: number;
  buyRials?: number;
  buyToman?: number;
  asOf?: string;
  footnote: string;
};

export function extractBonbastParam(html: string): string | undefined {
  const patterns = [
    /\$\.post\(\s*['"]\/json['"]\s*,\s*\{\s*param:\s*"([^"]+)"/,
    /param:\s*"([a-f0-9]{16,},[^"]+)"/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

/**
 * Bonbast documents toman. If a print is already in the millions it is treated
 * as rials so a unit change on their side is not silently multiplied by 10.
 */
export function streetQuoteToRials(
  raw: number,
  unitHint: "toman" | "rial" | "auto" = "auto",
): { toman: number; rials: number } | undefined {
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  let toman: number;
  let rials: number;
  if (unitHint === "rial" || (unitHint === "auto" && raw >= 1_000_000)) {
    rials = raw;
    toman = raw / 10;
  } else {
    toman = raw;
    rials = raw * 10;
  }
  if (rials < IRR_RIALS_MIN || rials > IRR_RIALS_MAX) return undefined;
  return { toman, rials };
}

export function parseLooseNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const n = Number(value.replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : undefined;
}

function bonbastAsOf(json: Record<string, unknown>): string | undefined {
  const last = json.last_modified;
  if (typeof last !== "string" || !last.trim()) return undefined;
  const text = last.trim();
  return /UTC|GMT|[A-Z]{2,5}$/i.test(text) ? text : `${text} UTC`;
}

export function quoteFromBonbastJson(json: unknown): IrrOpenMarketQuote | undefined {
  if (!json || typeof json !== "object") return undefined;
  const rec = json as Record<string, unknown>;
  const sell = parseLooseNumber(rec.usd1);
  if (sell == null) return undefined;
  const converted = streetQuoteToRials(sell, "toman");
  if (!converted) return undefined;
  const buyRaw = parseLooseNumber(rec.usd2);
  const buy = buyRaw != null ? streetQuoteToRials(buyRaw, "toman") : undefined;
  return {
    ok: true,
    source: "bonbast",
    sourceUrl: `${BONBAST_ORIGIN}/`,
    sourceLabel: "Bonbast open market",
    rials: converted.rials,
    toman: converted.toman,
    buyRials: buy?.rials,
    buyToman: buy?.toman,
    asOf: bonbastAsOf(rec),
    footnote: "Bonbast quotes the Tehran street market in toman. 1 toman = 10 rials.",
  };
}

export function quoteFromTgjuJson(json: unknown): IrrOpenMarketQuote | undefined {
  if (!json || typeof json !== "object") return undefined;
  const current = (json as { current?: Record<string, { p?: unknown; ts?: unknown }> }).current;
  const row = current?.price_dollar_rl;
  const raw = parseLooseNumber(row?.p);
  if (raw == null) return undefined;
  const converted = streetQuoteToRials(raw, "auto");
  if (!converted) return undefined;
  const asOf = typeof row?.ts === "string" ? row.ts : undefined;
  return {
    ok: true,
    source: "tgju",
    sourceUrl: TGJU_PROFILE,
    sourceLabel: "TGJU price_dollar_rl (street)",
    rials: converted.rials,
    toman: converted.toman,
    asOf,
    footnote:
      "TGJU street USD/IRR (price_dollar_rl). Shown in rials; 1 toman = 10 rials. Used because Bonbast was unreachable.",
  };
}
