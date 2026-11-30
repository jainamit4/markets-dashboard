import { handleCorsPreamble, jsonResponse } from "./cors";
import {
  BONBAST_ORIGIN,
  extractBonbastParam,
  quoteFromBonbastJson,
  quoteFromTgjuJson,
  type IrrOpenMarketQuote,
} from "../../src/lib/irrStreetQuote";

const USER_AGENT =
  "Mozilla/5.0 (compatible; markets-dashboard/1.0; +https://github.com/jainamit4/markets-dashboard)";

const TGJU_AJAX = "https://call.tgju.org/ajax.json";

export type { IrrOpenMarketQuote };
export type IrrOpenMarketError = {
  ok: false;
  error: string;
};
export type IrrOpenMarketResponse = IrrOpenMarketQuote | IrrOpenMarketError;

export {
  extractBonbastParam,
  quoteFromBonbastJson,
  quoteFromTgjuJson,
} from "../../src/lib/irrStreetQuote";

function cookieHeader(from: Headers): string | undefined {
  const getSetCookie = (from as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const parts =
    typeof getSetCookie === "function"
      ? getSetCookie.call(from)
      : [from.get("set-cookie")].filter((v): v is string => Boolean(v));
  if (parts.length === 0) return undefined;
  return parts
    .map((c) => c.split(";")[0])
    .filter(Boolean)
    .join("; ");
}

async function fetchBonbast(signal?: AbortSignal): Promise<IrrOpenMarketQuote> {
  const home = await fetch(`${BONBAST_ORIGIN}/`, {
    signal,
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      Referer: `${BONBAST_ORIGIN}/`,
    },
  });
  if (!home.ok) throw new Error(`Bonbast HTTP ${home.status}`);
  const html = await home.text();
  const param = extractBonbastParam(html);
  if (!param) throw new Error("Bonbast page had no /json param");

  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "application/json, text/javascript, */*; q=0.01",
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    "X-Requested-With": "XMLHttpRequest",
    Origin: BONBAST_ORIGIN,
    Referer: `${BONBAST_ORIGIN}/`,
  };
  const cookie = cookieHeader(home.headers);
  if (cookie) headers.Cookie = cookie;

  const jsonRes = await fetch(`${BONBAST_ORIGIN}/json`, {
    method: "POST",
    signal,
    headers,
    body: `param=${encodeURIComponent(param)}`,
  });
  if (!jsonRes.ok) throw new Error(`Bonbast /json HTTP ${jsonRes.status}`);
  const quote = quoteFromBonbastJson(await jsonRes.json());
  if (!quote) throw new Error("Bonbast /json had no usable USD print");
  return quote;
}

async function fetchTgju(signal?: AbortSignal): Promise<IrrOpenMarketQuote> {
  const res = await fetch(TGJU_AJAX, {
    signal,
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`TGJU HTTP ${res.status}`);
  const quote = quoteFromTgjuJson(await res.json());
  if (!quote) throw new Error("TGJU ajax.json had no usable price_dollar_rl");
  return quote;
}

export async function loadIrrOpenMarket(signal?: AbortSignal): Promise<IrrOpenMarketResponse> {
  const errors: string[] = [];
  try {
    return await fetchBonbast(signal);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "Bonbast failed");
  }
  try {
    return await fetchTgju(signal);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "TGJU failed");
  }
  return {
    ok: false,
    error: `No live open-market USD/IRR print (${errors.join("; ")}). Not fabricating a rate.`,
  };
}

export async function proxyIrrOpenMarket(request: Request): Promise<Response> {
  const pre = await handleCorsPreamble(request);
  if (pre instanceof Response) return pre;
  try {
    const payload = await loadIrrOpenMarket(request.signal);
    const status = payload.ok ? 200 : 502;
    return jsonResponse(payload, status, pre.cors);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Open-market fetch failed";
    return jsonResponse({ ok: false, error: message }, 502, pre.cors);
  }
}
