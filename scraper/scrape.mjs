// Збирач графіків ДТЕК Київські регіональні електромережі (dtek-krem.com.ua).
// Сайт захищений Imperva Incapsula, тому сторінку відкриваємо в headless Chrome
// і робимо ті самі запити, що й форма на сайті. Запускається GitHub Actions кожні ~10 хв.
import puppeteer from "puppeteer";

const SHUTDOWNS_URL = "https://www.dtek-krem.com.ua/ua/shutdowns";
const REGION = "kyiv-region";
const SUPABASE_URL = process.env.SUPABASE_URL || "https://jrureicdkzyhpdebjvhp.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_KEY || "sb_publishable_ZvDQRMTeX1jpebqrhQYn6w_OEeoAAGA"; // publishable key, not secret
const TOKEN = process.env.INGEST_TOKEN;        // secret: lets this script write data
const MAX_STREETS_PER_RUN = Number(process.env.MAX_STREETS || 6);

if (!TOKEN || !SUPABASE_KEY) {
  console.error("INGEST_TOKEN and SUPABASE_KEY are required");
  process.exit(1);
}

async function rpc(fn, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`rpc ${fn}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function select(path) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
  });
  if (!res.ok) throw new Error(`select ${path}: HTTP ${res.status}`);
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Kyiv calendar date (YYYY-MM-DD) of a unix timestamp
function kyivDate(unix) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(unix * 1000));
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const PAGE_STATE_JS = `(() => {
  if (typeof DisconSchedule !== 'undefined' && DisconSchedule.streets !== undefined) return {state: 'ready'};
  if (document.querySelector('iframe[src*="_Incapsula_Resource"][src*="wrid="]')) return {state: 'waiting'};
  const nav = performance.getEntriesByType('navigation')[0];
  return {state: 'loading', status: nav ? nav.responseStatus : 0};
})()`;

async function waitReady(page) {
  let deadline = Date.now() + 45_000;
  const hardStop = Date.now() + 5 * 60_000;
  for (;;) {
    let st = null;
    try { st = await page.evaluate(PAGE_STATE_JS); } catch { /* page reloading */ }
    if (st?.state === "ready") return;
    if (st?.state === "waiting") deadline = Date.now() + 45_000;
    if (st?.status >= 500) throw new Error(`site unavailable: HTTP ${st.status}`);
    if (Date.now() > deadline || Date.now() > hardStop) {
      throw new Error(st?.state === "waiting" ? "stuck in waiting room" : "blocked by bot protection");
    }
    await sleep(500);
  }
}

// the same request the site's own form sends; a stale updateFact makes the server include fact + preset
async function getHomeNum(page, city, street) {
  const raw = await page.evaluate(async (city, street) => {
    const meta = (n) => document.querySelector('meta[name="' + n + '"]').content;
    const resp = await fetch(meta("ajaxUrl"), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRF-Token": meta("csrf-token"),
      },
      body: new URLSearchParams([
        ["method", "getHomeNum"],
        ["data[0][name]", "city"], ["data[0][value]", city],
        ["data[1][name]", "street"], ["data[1][value]", street],
        ["data[2][name]", "updateFact"], ["data[2][value]", "01.01.2000 00:00"],
      ]),
    });
    if (!resp.ok) return "HTTP " + resp.status;
    return resp.text();
  }, city, street);
  if (raw.trim().startsWith("<")) throw new Error("blocked: ajax returned HTML");
  if (raw.startsWith("HTTP ")) throw new Error("ajax " + raw);
  const data = JSON.parse(raw);
  if (!data.result) throw new Error("site error: " + (data.text || "unknown"));
  return data;
}

const asObj = (v) => (v && !Array.isArray(v) && typeof v === "object" ? v : {});
const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);

function scheduleRows(fact, preset) {
  const names = asObj(preset?.sch_names);
  const rows = [];
  for (const [ts, groups] of Object.entries(asObj(fact?.data))) {
    const day = kyivDate(Number(ts));
    for (const [gid, slots] of Object.entries(asObj(groups))) {
      const hours = [];
      for (let h = 1; h <= 24; h++) hours.push(asObj(slots)[String(h)] || "yes");
      rows.push({ group_id: gid, group_name: names[gid] || gid, day, hours });
    }
  }
  return rows;
}

function houseRows(data) {
  return Object.entries(asObj(data.data)).map(([house, info]) => ({
    house,
    groups: asList(info.sub_type_reason),
    outage: info.type || info.sub_type
      ? { planned: info.type === "1", reason: info.sub_type || "", start: info.start_date || "", end: info.end_date || "" }
      : null,
  }));
}

async function main() {
  const started = new Date().toISOString();
  const status = { ok: false, started, region: REGION };
  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(SHUTDOWNS_URL, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await waitReady(page);

    const streets = await page.evaluate(() => DisconSchedule.streets);
    let fact = await page.evaluate(() => (typeof DisconSchedule.fact === "object" ? DisconSchedule.fact : null));
    let preset = await page.evaluate(() => (typeof DisconSchedule.preset === "object" ? DisconSchedule.preset : null));
    const cities = Object.keys(asObj(streets));
    status.cities = cities.length;

    // 1. schedules for every group
    if (!fact?.data || !preset?.sch_names) {
      const city = cities[0];
      const resp = await getHomeNum(page, city, asList(streets[city])[0]);
      fact = fact?.data ? fact : resp.fact;
      preset = preset?.sch_names ? preset : resp.preset;
    }
    const rows = scheduleRows(fact, preset);
    status.groups = new Set(rows.map((r) => r.group_id)).size;
    status.days = [...new Set(rows.map((r) => r.day))].sort();
    status.source_update = fact?.update || null;
    if (rows.length) await rpc("ingest_schedule", { p_token: TOKEN, p_region: REGION, p_rows: rows, p_source_update: fact?.update || null });

    // 2. city/street list, refreshed once a day
    const meta = await select(`meta?key=eq.streets_synced&select=updated_at`);
    const fresh = meta[0] && Date.now() - Date.parse(meta[0].updated_at) < 24 * 3600_000;
    if (!fresh && cities.length) {
      const pairs = [];
      for (const c of cities) for (const s of asList(streets[c])) pairs.push([c, s]);
      for (let i = 0; i < pairs.length; i += 4000) {
        await rpc("ingest_streets", { p_token: TOKEN, p_region: REGION, p_rows: pairs.slice(i, i + 4000) });
      }
      await rpc("set_meta", { p_token: TOKEN, p_key: "streets_synced", p_value: { pairs: pairs.length, cities: cities.length } });
      status.streets_synced = pairs.length;
    }

    // 3. houses → queues for streets that visitors asked about
    const queue = await rpc("next_street_requests", { p_token: TOKEN, p_limit: MAX_STREETS_PER_RUN });
    status.streets_done = 0;
    for (const req of queue || []) {
      try {
        const data = await getHomeNum(page, req.city, req.street);
        await rpc("ingest_houses", { p_token: TOKEN, p_region: REGION, p_city: req.city, p_street: req.street, p_rows: houseRows(data) });
        status.streets_done++;
      } catch (e) {
        await rpc("fail_street_request", { p_token: TOKEN, p_region: REGION, p_city: req.city, p_street: req.street, p_error: String(e.message || e) });
        if (String(e.message).startsWith("blocked")) break;
      }
      await sleep(2500);
    }
    status.ok = true;
  } catch (e) {
    status.error = String(e.message || e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    status.finished = new Date().toISOString();
    console.log(JSON.stringify(status));
    try { await rpc("set_meta", { p_token: TOKEN, p_key: "scrape", p_value: status }); } catch (e) { console.error(e.message); }
  }
}

main();
