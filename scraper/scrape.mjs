// Збирач графіків ДТЕК: Київські регіональні електромережі (Київщина) і Київські електромережі (Київ).
// Сайти захищені Imperva Incapsula, тому сторінки відкриваємо в headless Chrome
// і робимо ті самі запити, що й форма на сайті. Запускається GitHub Actions кожні ~10 хв.
import puppeteer from "puppeteer";

// region id in the database → DTEK site. cityName: the site lists streets of this one city only.
const REGIONS = [
  { id: "kyiv-region", url: "https://www.dtek-krem.com.ua/ua/shutdowns", metaKey: "scrape" },
  { id: "kyiv", url: "https://www.dtek-kem.com.ua/ua/shutdowns", metaKey: "scrape:kyiv", cityName: "м. Київ" },
];
const SUPABASE_URL = process.env.SUPABASE_URL || "https://jrureicdkzyhpdebjvhp.supabase.co";
const SUPABASE_KEY = process.env.SUPABASE_KEY || "sb_publishable_ZvDQRMTeX1jpebqrhQYn6w_OEeoAAGA"; // publishable key, not secret
const TOKEN = process.env.INGEST_TOKEN;        // secret: lets this script write data
const MAX_STREETS_PER_RUN = Number(process.env.MAX_STREETS || 6);
const FAIL_AFTER_RUNS = Number(process.env.FAIL_AFTER_RUNS || 3); // failed runs in a row before the job is marked failed
// after the site blocks us, leave it alone for a while instead of knocking every few minutes:
// from the 2nd blocked run in a row wait 10, 20, 40, then 60 minutes between tries
const BLOCK_PAUSE_MIN = [0, 0, 10, 20, 40, 60];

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

// what the page shows instead of the schedule, so a block can be told apart from a changed site
const DIAG_JS = `(() => {
  const nav = performance.getEntriesByType('navigation')[0];
  const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();
  const incident = (document.documentElement.innerHTML.match(/incident[^0-9]{0,40}([0-9-]{6,})/i) || [])[1] || null;
  return {
    http: nav ? nav.responseStatus : 0, url: location.href, title: document.title.slice(0, 120),
    text: text.slice(0, 300), incident,
    incapsula: /_Incapsula_Resource|incapsula|imperva/i.test(document.documentElement.innerHTML),
    has_discon: typeof DisconSchedule !== 'undefined',
    frames: [...document.querySelectorAll('iframe')].map((f) => (f.getAttribute('src') || '').slice(0, 80)).slice(0, 3),
  };
})()`;

async function diagnose(page) {
  try { return await page.evaluate(DIAG_JS); } catch (e) { return { error: String(e.message || e).slice(0, 200) }; }
}

// during emergency outages (ordered by Ukrenergo) DTEK takes the schedule widget off the page and shows a notice instead
const EMERGENCY_RE = /екстрені відключення|графіки відключень при цьому не діють/i;
const EMERGENCY_JS = `(() => {
  if (document.readyState !== 'complete' || typeof DisconSchedule !== 'undefined') return null;
  const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();
  return text.slice(0, 600);
})()`;

async function waitReady(page) {
  const start = Date.now();
  let deadline = Date.now() + 45_000;
  const hardStop = Date.now() + 5 * 60_000;
  for (;;) {
    let st = null;
    try { st = await page.evaluate(PAGE_STATE_JS); } catch { /* page reloading */ }
    if (st?.state === "ready") return;
    if (st?.state === "waiting") deadline = Date.now() + 45_000;
    if (st?.status >= 500) throw new Error(`site unavailable: HTTP ${st.status}`);
    if (st?.state === "loading" && Date.now() - start > 15_000) {
      let text = null;
      try { text = await page.evaluate(EMERGENCY_JS); } catch { /* page reloading */ }
      if (text && EMERGENCY_RE.test(text)) {
        const err = new Error("emergency outages: DTEK suspended schedules");
        err.emergency = true;
        err.notice = (text.match(/[^.!?]*(?:екстрені відключення|графіки відключень при цьому не діють)[^.!?]*[.!?]?/gi) || []).map((x) => x.trim()).join(" ").slice(0, 300);
        err.diag = await diagnose(page);
        throw err;
      }
    }
    if (Date.now() > deadline || Date.now() > hardStop) {
      const err = new Error(st?.state === "waiting" ? "stuck in waiting room" : "blocked by bot protection");
      err.diag = await diagnose(page);
      throw err;
    }
    await sleep(500);
  }
}

// the same request the site's own form sends; a stale updateFact makes the server include fact + preset
async function getHomeNum(page, city, street) {
  const raw = await page.evaluate(async (city, street) => {
    const fields = [];
    if (city !== null) fields.push(["city", city]);
    fields.push(["street", street], ["updateFact", "01.01.2000 00:00"]);
    const meta = (n) => document.querySelector('meta[name="' + n + '"]').content;
    const resp = await fetch(meta("ajaxUrl"), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRF-Token": meta("csrf-token"),
      },
      body: new URLSearchParams([["method", "getHomeNum"],
        ...fields.flatMap(([n, v], i) => [["data[" + i + "][name]", n], ["data[" + i + "][value]", v]])]),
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

// streets on the page: {city: [streets]} for the region site, or a plain list for a one-city site
function streetPairs(streets, region) {
  if (Array.isArray(streets)) return streets.map((s) => [region.cityName, typeof s === "string" ? s : s?.name || String(s)]);
  const pairs = [];
  for (const [c, list] of Object.entries(asObj(streets))) for (const s of asList(list)) pairs.push([c, s]);
  return pairs;
}

const short = (v, n = 1500) => { try { return JSON.stringify(v).slice(0, n); } catch { return String(v).slice(0, n); } };

// the DTEK site sometimes does not let the browser through in time (bot check, waiting room, a slow answer):
// try the page once more before giving up on this run
const REGION_ATTEMPTS = 2;
async function openRegion(browser, region) {
  let ctx;
  for (let attempt = 1; attempt <= REGION_ATTEMPTS; attempt++) {
    ctx = await openRegionOnce(browser, region);
    ctx.status.attempts = attempt;
    if (ctx.status.ok || ctx.status.mode === "emergency") return ctx; // a retry won't bring the schedule back
    console.log(`::warning::${region.id}: спроба ${attempt} не вдалась: ${ctx.status.error}`);
    if (ctx.status.diag) console.log(`${region.id} diag: ${short(ctx.status.diag, 800)}`);
    // a flat refusal (HTTP 403) from the site's bot protection: knocking again right away only makes it worse
    if (ctx.status.diag?.http === 403) {
      console.log(`${region.id}: ДТЕК відмовив (HTTP 403), повторну спробу пропущено`);
      return ctx;
    }
    if (attempt < REGION_ATTEMPTS) {
      await ctx.page.close().catch(() => {});
      await sleep(15_000);
    }
  }
  return ctx;
}

// opens the region page and refreshes its schedules and street list; returns a worker for house lookups
async function openRegionOnce(browser, region) {
  const status = { ok: false, started: new Date().toISOString(), region: region.id };
  const page = await browser.newPage();
  const ctx = { region, page, status, cityParam: undefined };
  try {
    await page.goto(region.url, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await waitReady(page);

    const streets = await page.evaluate(() => DisconSchedule.streets);
    let fact = await page.evaluate(() => (typeof DisconSchedule.fact === "object" ? DisconSchedule.fact : null));
    let preset = await page.evaluate(() => (typeof DisconSchedule.preset === "object" ? DisconSchedule.preset : null));
    const pairs = streetPairs(streets, region);
    status.cities = new Set(pairs.map((p) => p[0])).size;
    status.streets = pairs.length;

    // how this site wants the city in the ajax form: the real name, or no city field at all
    const modes = { name: (c) => c, none: () => null, empty: () => "" };
    ctx.lookup = async (city, street) => {
      const tries = ctx.cityParam ? [ctx.cityParam] : region.cityName ? ["name", "none", "empty"] : ["name"];
      let last;
      for (const m of tries) {
        try { const d = await getHomeNum(page, modes[m](city), street); ctx.cityParam = m; return d; }
        catch (e) { last = e; if (String(e.message).startsWith("blocked")) throw e; }
      }
      throw last;
    };

    // 1. schedules for every group
    let sample = null;
    if ((!fact?.data || !preset?.sch_names) && pairs.length) {
      sample = await ctx.lookup(pairs[0][0], pairs[0][1]);
      fact = fact?.data ? fact : sample.fact;
      preset = preset?.sch_names ? preset : sample.preset;
    }
    const rows = scheduleRows(fact, preset);
    status.groups = new Set(rows.map((r) => r.group_id)).size;
    status.days = [...new Set(rows.map((r) => r.day))].sort();
    status.source_update = fact?.update || null;
    if (rows.length) await rpc("ingest_schedule", { p_token: TOKEN, p_region: region.id, p_rows: rows, p_source_update: fact?.update || null });

    // a snapshot of what a new site sends, so its format can be checked without a browser
    if (region.cityName) {
      try {
        if (!sample && pairs.length) sample = await ctx.lookup(pairs[0][0], pairs[0][1]);
        const ds = await page.evaluate(() => Object.keys(DisconSchedule));
        await rpc("set_meta", { p_token: TOKEN, p_key: "probe:" + region.id, p_value: {
          at: new Date().toISOString(), discon_keys: ds, streets_type: Array.isArray(streets) ? "array" : typeof streets,
          streets_sample: short(Array.isArray(streets) ? streets.slice(0, 5) : Object.fromEntries(Object.entries(asObj(streets)).slice(0, 2)), 800),
          pairs: pairs.length, first_pair: pairs[0] || null, city_param: ctx.cityParam || "unknown",
          fact_days: Object.keys(asObj(fact?.data)).length, fact_group_keys: Object.keys(asObj(Object.values(asObj(fact?.data))[0])).slice(0, 30),
          preset_keys: Object.keys(asObj(preset)), sch_names: short(preset?.sch_names, 600),
          sample_keys: sample ? Object.keys(sample) : null, sample_houses: sample ? short(Object.fromEntries(Object.entries(asObj(sample.data)).slice(0, 3)), 1500) : null,
        } });
      } catch (e) { status.probe_error = String(e.message || e); }
    }

    // 2. city/street list, refreshed once a day
    const key = region.id === "kyiv-region" ? "streets_synced" : "streets_synced:" + region.id;
    const meta = await select(`meta?key=eq.${encodeURIComponent(key)}&select=updated_at`);
    const fresh = meta[0] && Date.now() - Date.parse(meta[0].updated_at) < 24 * 3600_000;
    if (!fresh && pairs.length) {
      for (let i = 0; i < pairs.length; i += 4000) {
        await rpc("ingest_streets", { p_token: TOKEN, p_region: region.id, p_rows: pairs.slice(i, i + 4000) });
      }
      await rpc("set_meta", { p_token: TOKEN, p_key: key, p_value: { pairs: pairs.length, cities: status.cities } });
      status.streets_synced = pairs.length;
    }
    status.ok = true;
  } catch (e) {
    status.error = String(e.message || e);
    if (e.diag) status.diag = e.diag;
    if (e.emergency) { status.mode = "emergency"; status.notice = e.notice; }
  }
  return ctx;
}

// a run that took DTEK's emergency notice for a block (before this check existed) is not a block either
const isBlock = (st) => st && !st.ok && /blocked|waiting room/.test(st.error || "") && !EMERGENCY_RE.test(st.diag?.text || "");

// minutes left to wait before this region may be tried again, or 0
function pauseLeft(prev) {
  if (!isBlock(prev)) return 0;
  const pause = BLOCK_PAUSE_MIN[Math.min(prev.fail_streak || 1, BLOCK_PAUSE_MIN.length - 1)];
  const since = (Date.now() - Date.parse(prev.finished || prev.started || 0)) / 60_000;
  return since < pause ? Math.ceil(pause - since) : 0;
}

async function main() {
  const prevs = {};
  for (const region of REGIONS) {
    try { prevs[region.id] = (await select(`meta?key=eq.${encodeURIComponent(region.metaKey)}&select=value`))[0]?.value || null; }
    catch { prevs[region.id] = null; }
  }
  const active = REGIONS.filter((r) => {
    const left = pauseLeft(prevs[r.id]);
    if (left) console.log(`${r.id}: ДТЕК блокував ${prevs[r.id].fail_streak} раз(и) поспіль, пауза ще ${left} хв`);
    return !left;
  });
  if (!active.length) return; // nothing to do this run: don't even open a browser

  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"],
  });
  const ctxs = {};
  try {
    for (const region of active) ctxs[region.id] = await openRegion(browser, region);

    // 3. houses → queues for streets that visitors asked about
    const queue = await rpc("next_street_requests", { p_token: TOKEN, p_limit: MAX_STREETS_PER_RUN });
    for (const c of Object.values(ctxs)) c.status.streets_done = 0;
    for (const req of queue || []) {
      const ctx = ctxs[req.region];
      if ((!ctx || ctx.status.mode === "emergency") && REGIONS.some((r) => r.id === req.region)) continue; // region paused or in emergency mode: leave the request waiting
      try {
        if (!ctx?.lookup || ctx.blocked) throw new Error(ctx?.status.error || "unknown region " + req.region);
        const data = await ctx.lookup(req.city, req.street);
        await rpc("ingest_houses", { p_token: TOKEN, p_region: req.region, p_city: req.city, p_street: req.street, p_rows: houseRows(data) });
        ctx.status.streets_done++;
      } catch (e) {
        await rpc("fail_street_request", { p_token: TOKEN, p_region: req.region, p_city: req.city, p_street: req.street, p_error: String(e.message || e) });
        if (ctx && String(e.message).startsWith("blocked")) ctx.blocked = true;
      }
      await sleep(2500);
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    for (const region of active) {
      const st = ctxs[region.id]?.status || { ok: false, region: region.id, error: "not started" };
      st.finished = new Date().toISOString();
      if (!st.ok) {
        // one bad run is normal for this site; fail the job (and send GitHub's email) only when it keeps failing
        const prev = prevs[region.id];
        st.fail_streak = (prev && !prev.ok && prev.mode === st.mode ? prev.fail_streak || 1 : 0) + 1;
        const msg = `${region.id}: ${st.error || "unknown error"} (збій поспіль: ${st.fail_streak})`;
        if (st.mode === "emergency") {
          console.log(`::notice::${region.id}: ДТЕК ввів екстрені відключення, графіки не діють`);
        } else if (region.id === "kyiv-region" && st.fail_streak >= FAIL_AFTER_RUNS) {
          process.exitCode = 1;
          console.log(`::error::${msg}`);
        } else {
          console.log(`::warning::${msg}`);
        }
      }
      console.log(JSON.stringify(st));
      try { await rpc("set_meta", { p_token: TOKEN, p_key: region.metaKey, p_value: st }); } catch (e) { console.error(e.message); }
    }
  }
}

main();
