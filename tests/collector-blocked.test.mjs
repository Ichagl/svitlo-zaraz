// The "DTEK is blocking the collector" notice must only use the collector status of the region on screen.
// Run: node --test tests/collector-blocked.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../site/app.js", import.meta.url), "utf8");
const pick = (re) => { const m = src.match(re); assert.ok(m, "not found in app.js: " + re); return m[0]; };
const blockedSrc = pick(/const collectorBlocked = \(\) =>[\s\S]*?3600e3;/);
const loadSrc = pick(/async function loadScrapeState\(region\) \{[\s\S]*?\n\}/);

function setup(region, metaResult) {
  return new Function("ctx", `
    let scrapeState = ctx.state;
    const R = () => ctx.region;
    const SCRAPE_KEY = { "kyiv-region": "scrape", kyiv: "scrape:kyiv" };
    const api = { get: async () => { if (ctx.fail) throw new Error("500"); return ctx.rows; } };
    ${blockedSrc}
    ${loadSrc}
    return { blocked: collectorBlocked, load: loadScrapeState, state: () => scrapeState };
  `)({ region, ...metaResult });
}
const recent = () => new Date(Date.now() - 20 * 60e3).toISOString();
const blockedRegion = { ok: false, region: "kyiv-region", error: "blocked by bot protection", finished: recent() };

test("blocked status of the region on screen shows the notice", () => {
  assert.equal(setup("kyiv-region", { state: blockedRegion }).blocked(), true);
});

test("another region's blocked status does not show the notice", () => {
  assert.equal(setup("kyiv", { state: blockedRegion }).blocked(), false);
});

test("a failed status request for the new region drops the old region's status", async () => {
  const s = setup("kyiv", { state: blockedRegion, fail: true });
  await s.load("kyiv");
  assert.equal(s.state(), null);
  assert.equal(s.blocked(), false);
});

test("a failed request for the same region keeps its last known status", async () => {
  const s = setup("kyiv-region", { state: blockedRegion, fail: true });
  await s.load("kyiv-region");
  assert.equal(s.blocked(), true);
});

test("a late failure for the previous region keeps the new region's status", async () => {
  const s = setup("kyiv", { state: { ...blockedRegion, region: "kyiv" }, fail: true });
  await s.load("kyiv-region"); // the request for the region shown before fails after the switch
  assert.equal(s.blocked(), true);
});

test("emergency mode and old runs do not count as a block", () => {
  assert.equal(setup("kyiv-region", { state: { ...blockedRegion, mode: "emergency" } }).blocked(), false);
  assert.equal(setup("kyiv-region", { state: { ...blockedRegion, finished: new Date(Date.now() - 4 * 3600e3).toISOString() } }).blocked(), false);
});
