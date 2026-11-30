/**
 * FX hygiene + IRR open-market parser checks (Node 22 type-stripping).
 * Run: node --experimental-strip-types scripts/test-fx-hygiene.mjs
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  extractBonbastParam,
  quoteFromBonbastJson,
  quoteFromTgjuJson,
  streetQuoteToRials,
} from "../src/lib/irrStreetQuote.ts";
import { windowChange } from "../src/lib/ranges.ts";
import {
  cleanMarketPoints,
  dropIsolatedSpikes,
  findSustainedBreaks,
  pickSaneLast,
} from "../src/lib/seriesHygiene.ts";

const day = 86_400_000;
const t0 = Date.UTC(2026, 0, 1);

function series(values, start = t0) {
  return values.map((v, i) => ({ t: start + i * day, v }));
}

const quiet = series(Array.from({ length: 30 }, (_, i) => 100 + i * 0.2));
const quietClean = cleanMarketPoints(quiet);
assert.equal(quietClean.droppedOutliers, 0);
assert.equal(quietClean.points.length, quiet.length);
assert.equal(quietClean.conventionBreakAt, undefined);

const spiked = series([100, 101, 100, 1, 102, 103, 101]);
const spikedClean = dropIsolatedSpikes(spiked, 8, 2);
assert.equal(spikedClean.dropped, 1);
assert.deepEqual(
  spikedClean.kept.map((p) => p.v),
  [100, 101, 100, 102, 103, 101],
);

const irrLike = series([
  42025, 42025, 42000, 42025, 42025, 42000, 42025, 42025, 42025, 42025,
  993585, 993585, 993585, 1_050_000, 1_055_000, 1_000_000, 1_000_000, 1_025_000,
  1_163_868, 1212, 1212, 1_220_255, 1_225_525, 1_280_555, 1_284_116,
]);
const breaks = findSustainedBreaks(irrLike);
assert.ok(breaks.length >= 1, "expected a convention break after the 42k regime");
assert.equal(irrLike[breaks[0]].v, 993585);

const irrClean = cleanMarketPoints(irrLike);
assert.ok(irrClean.conventionBreakAt);
assert.ok(irrClean.points.every((p) => p.v > 10_000), "pre-break 42k points and 1212 spikes removed");
assert.ok(irrClean.droppedOutliers >= 2);
assert.ok(!irrClean.points.some((p) => p.v === 1212));
const irrChg = windowChange(irrClean.points);
assert.ok(irrChg);
assert.ok(Math.abs(irrChg.pct) < 80, `range % should not be thousands, got ${irrChg.pct}`);

assert.equal(pickSaneLast(1212, irrClean.points), irrClean.points[irrClean.points.length - 1].v);
assert.equal(pickSaneLast(1_284_116, irrClean.points), 1_284_116);

const sample = JSON.parse(await readFile(new URL("../public/sample-data/IRR_X.json", import.meta.url), "utf8"));
const sampleClean = cleanMarketPoints(sample.ranges["1y"].points);
assert.ok(sampleClean.conventionNote);
assert.ok(!sampleClean.points.some((p) => p.v < 10_000));
const sampleChg = windowChange(sampleClean.points);
assert.ok(sampleChg && sampleChg.pct < 500, `sample 1Y range % was ${sampleChg?.pct}`);

const html = `$.post('/json', {param: "abc123def4567890aaaa,vAbvx,2026-11-30-02-59-50"}, function(json) {`;
assert.equal(extractBonbastParam(html), "abc123def4567890aaaa,vAbvx,2026-11-30-02-59-50");

const toman = streetQuoteToRials(302700, "toman");
assert.deepEqual(toman, { toman: 302700, rials: 3_027_000 });
const alreadyRials = streetQuoteToRials(2_989_700, "auto");
assert.deepEqual(alreadyRials, { toman: 298970, rials: 2_989_700 });

const bonbast = quoteFromBonbastJson({
  usd1: "302700",
  usd2: "302500",
  last_modified: "November 30, 2026 02:59",
});
assert.equal(bonbast?.ok, true);
assert.equal(bonbast?.rials, 3_027_000);
assert.equal(bonbast?.toman, 302700);
assert.equal(bonbast?.buyRials, 3_025_000);
assert.equal(bonbast?.asOf, "November 30, 2026 02:59 UTC");

const tgju = quoteFromTgjuJson({
  current: { price_dollar_rl: { p: "2,989,700", ts: "2026-11-29 00:00:00" } },
});
assert.equal(tgju?.ok, true);
assert.equal(tgju?.rials, 2_989_700);
assert.equal(tgju?.toman, 298970);

assert.equal(quoteFromBonbastJson({ usd1: "1" }), undefined, "must not accept a fabricated tiny rate");

console.log("fx hygiene checks passed");
