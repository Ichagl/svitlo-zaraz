// Тест логіки send-push з підробленими Supabase і web-push:
//   node --experimental-strip-types --test supabase/functions/send-push/run.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { run, classify, message, BACKOFF_MIN } from "./run.ts";

// --- a tiny in-memory stand-in for the parts of supabase-js that run.ts uses ---
function fakeDb(init: Record<string, any[]>) {
  const t: Record<string, any[]> = { push_config: [], push_events: [], push_watch: [], push_subs: [], push_retries: [], ...init };
  const join = (row: any, sel: string) => (sel.includes("sub:push_subs") ? { ...row, sub: t.push_subs.find((s) => s.id === row.sub_id) || null } : { ...row });
  function from(name: string) {
    const f: Array<(r: any) => boolean> = [];
    let op = "select", sel = "*", patch: any = null, row: any = null, opts: any = {}, single = false, lim = Infinity, retSel = false;
    const q: any = {
      select(s = "*") { if (op === "select") sel = s; else retSel = true; return q; },
      update(p: any) { op = "update"; patch = p; return q; },
      delete() { op = "delete"; return q; },
      upsert(r: any, o: any) { op = "upsert"; row = r; opts = o; return q; },
      eq(k: string, v: any) { f.push((r) => r[k] === v); return q; },
      is(k: string, v: any) { f.push((r) => (r[k] ?? null) === v); return q; },
      lte(k: string, v: any) { f.push((r) => r[k] <= v); return q; },
      order() { return q; },
      limit(n: number) { lim = n; return q; },
      single() { single = true; return q; },
      then(res: any, rej: any) { return Promise.resolve(exec()).then(res, rej); },
    };
    function exec() {
      const rows = t[name];
      const hit = rows.filter((r) => f.every((p) => p(r)));
      if (op === "select") { const out = hit.slice(0, lim).map((r) => join(r, sel)); return { data: single ? out[0] ?? null : out, error: single && !out[0] ? { message: "none" } : null }; }
      if (op === "update") { hit.forEach((r) => Object.assign(r, patch)); return { data: retSel ? hit.map((r) => ({ ...r })) : null, error: null }; }
      if (op === "delete") {
        t[name] = rows.filter((r) => !hit.includes(r));
        if (name === "push_subs") for (const s of hit) { t.push_watch = t.push_watch.filter((w) => w.sub_id !== s.id); t.push_retries = t.push_retries.filter((x) => x.sub_id !== s.id); }
        return { data: null, error: null };
      }
      if (op === "upsert") {
        const keys = opts.onConflict.split(",");
        if (!rows.some((r) => keys.every((k: string) => r[k] === row[k]))) rows.push({ ...row });
        return { data: null, error: null };
      }
    }
    return q;
  }
  return { t, from };
}

// web-push stand-in: answers per endpoint from a script of results (ok, or an HTTP code to fail with)
function fakePush(script: Record<string, Array<number | "ok" | "net">>) {
  const calls: any[] = [];
  return {
    calls,
    setVapidDetails() {},
    async sendNotification(sub: any, payload: string, opts: any) {
      calls.push({ endpoint: sub.endpoint, payload, opts });
      const r = (script[sub.endpoint] || []).shift() ?? "ok";
      if (r === "ok") return;
      if (r === "net") throw new Error("socket hang up");
      throw Object.assign(new Error("push failed"), { statusCode: r, body: `HTTP ${r}` });
    },
  };
}

const T0 = Date.parse("2026-12-19T10:00:00Z");
const at = (min: number) => () => new Date(T0 + min * 60_000);
function world() {
  return {
    push_config: [{ id: 1, subject: "mailto:x", public_key: "p", private_key: "k" }],
    push_subs: [{ id: "a", endpoint: "https://a", p256dh: "1", auth: "1" }, { id: "b", endpoint: "https://b", p256dh: "1", auth: "1" }],
    push_watch: [
      { sub_id: "a", region: "r", city: "c", street: "вул. Шевченка", house: "12", label: "Дім", gid: null, sched: true },
      { sub_id: "b", region: "r", city: "c", street: "вул. Шевченка", house: "12", label: "Мама", gid: null, sched: true },
    ],
    push_events: [{ id: 1, region: "r", city: "c", street: "вул. Шевченка", house: "12", kind: "emergency", info: {}, created_at: new Date(T0).toISOString(), sent_at: null }],
  };
}

test("classify", () => {
  assert.equal(classify({ statusCode: 410 }), "gone");
  assert.equal(classify({ statusCode: 404 }), "gone");
  assert.equal(classify({ statusCode: 429 }), "retry");
  assert.equal(classify({ statusCode: 503 }), "retry");
  assert.equal(classify(new Error("socket hang up")), "retry");
  assert.equal(classify({ statusCode: 400 }), "fail");
  assert.equal(classify({ statusCode: 403 }), "fail");
});

test("a temporary failure is retried after 1 minute and then delivered", async () => {
  const db = fakeDb(world()); const wp = fakePush({ "https://a": [503] });
  let r = await run(db, wp, at(0));
  assert.equal(r.body.sent, 1); assert.equal(r.body.queued, 1);
  assert.equal(db.t.push_retries.length, 1);
  assert.equal(db.t.push_retries[0].next_at, new Date(T0 + BACKOFF_MIN[0] * 60_000).toISOString());
  r = await run(db, wp, at(0.5));                       // not due yet
  assert.equal(r.body.retried, 0);
  r = await run(db, wp, at(1));
  assert.equal(r.body.retry_sent, 1); assert.equal(db.t.push_retries.length, 0);
  const last = wp.calls.at(-1);
  assert.equal(last.endpoint, "https://a");
  assert.equal(last.payload, wp.calls[0].payload);       // same text as the first try
  assert.equal(last.opts.TTL, 6 * 3600 - 60);            // only what is left of the event's TTL
  assert.equal(r.body.events, 0);                         // the event itself is not sent again
});

test("gives up after 1 + 3 tries with 1, 5, 15 minutes between them", async () => {
  const db = fakeDb(world()); const wp = fakePush({ "https://a": ["net", 500, 429, 502] });
  await run(db, wp, at(0));
  await run(db, wp, at(1)); assert.equal(db.t.push_retries[0].attempts, 2);
  assert.equal(db.t.push_retries[0].next_at, new Date(T0 + (1 + 5) * 60_000).toISOString());
  await run(db, wp, at(6)); assert.equal(db.t.push_retries[0].attempts, 3);
  assert.equal(db.t.push_retries[0].next_at, new Date(T0 + (6 + 15) * 60_000).toISOString());
  const r = await run(db, wp, at(21));
  assert.equal(r.body.dropped, 1); assert.equal(db.t.push_retries.length, 0);
  assert.equal(wp.calls.filter((c) => c.endpoint === "https://a").length, 4);
});

test("no retry for a permanent error; 410 removes the subscription", async () => {
  const db = fakeDb(world()); const wp = fakePush({ "https://a": [400], "https://b": [410] });
  const r = await run(db, wp, at(0));
  assert.equal(r.body.queued, 0); assert.equal(r.body.gone, 1);
  assert.equal(db.t.push_retries.length, 0);
  assert.deepEqual(db.t.push_subs.map((s: any) => s.id), ["a"]);
});

test("a retry never outlives the event's TTL", async () => {
  const w = world(); w.push_events[0].kind = "sched_off"; w.push_events[0].info = { at: "10:30", until: "14:00" };
  const db = fakeDb(w); const wp = fakePush({ "https://a": [503, 503, 503] });
  await run(db, wp, at(20));                               // 20 of 30 minutes already gone
  await run(db, wp, at(21));                               // 2nd try fails, next would be at 26 (< 30): kept
  assert.equal(db.t.push_retries.length, 1);
  const r = await run(db, wp, at(26));                     // 3rd try fails, next at 41 > 30: dropped
  assert.equal(r.body.dropped, 1); assert.equal(db.t.push_retries.length, 0);
});

test("a failure too close to the end of the TTL is not queued", async () => {
  const w = world(); w.push_events[0].kind = "sched_off"; w.push_events[0].info = { at: "10:30" };
  const db = fakeDb(w); const wp = fakePush({ "https://a": [503] });
  const r = await run(db, wp, at(29.5));
  assert.equal(r.body.queued, 0);
});

test("a subscription that disappears on retry is removed with its retry", async () => {
  const db = fakeDb(world()); const wp = fakePush({ "https://a": [503, 410] });
  await run(db, wp, at(0));
  const r = await run(db, wp, at(1));
  assert.equal(r.body.gone, 1); assert.equal(db.t.push_retries.length, 0);
  assert.ok(!db.t.push_subs.some((s: any) => s.id === "a"));
});

test("a retry claimed by a parallel call is skipped", async () => {
  const db = fakeDb(world()); const wp = fakePush({ "https://a": [503] });
  await run(db, wp, at(0));
  // right after this call lists the due retries, a parallel call claims the row (moves next_at)
  const orig = db.from; let done = false;
  db.from = (n: string) => {
    const q = orig(n);
    if (n === "push_retries") {
      const th = q.then;
      q.then = (res: any, rej: any) => th.call(q, (v: any) => {
        if (!done && Array.isArray(v?.data) && v.data.length) { done = true; db.t.push_retries[0].next_at = "2099-01-01T00:00:00.000Z"; }
        return res(v);
      }, rej);
    }
    return q;
  };
  const r = await run(db, wp, at(1));
  assert.equal(r.body.retried, 0);
  assert.equal(wp.calls.length, 2);                        // only the first run's two sends
});

test("emergency messages: new end time and what happens after the repair", () => {
  const ev = (kind: string, info: any) => message({ kind, info, street: "вул. Шевченка", house: "12" }, "Дім")!;
  const moved = ev("emergency_end", { end: "07:50 18.12.2026", old_end: "03:50 18.12.2026" });
  assert.match(moved.title, /новий час/); assert.match(moved.body, /07:50 18\.12\.2026, раніше було 03:50/);
  assert.doesNotMatch(ev("emergency_end", { end: "07:50 18.12.2026", old_end: null }).body, /раніше/);
  const off = ev("restored", { sched: { state: 1, until: "07:00" } });
  assert.match(off.body, /зараз вимкнення до 07:00/); assert.doesNotMatch(off.body, /має бути/);
  assert.match(ev("restored", { sched: { state: 0 } }).body, /Світло вже має бути/);
  assert.match(ev("restored", {}).body, /Світло вже має бути/);                // events queued before this change
});

test("neighbours' warning: clear that it is not confirmed, high urgency, one hour TTL", async () => {
  const w = world(); w.push_events[0].kind = "neighbors_off"; w.push_events[0].info = { n: 3, gid: "g" };
  const db = fakeDb(w); const wp = fakePush({});
  await run(db, wp, at(0));
  assert.equal(wp.calls.length, 2); assert.equal(wp.calls[0].opts.TTL, 3600); assert.equal(wp.calls[0].opts.urgency, "high");
  const p = JSON.parse(wp.calls[0].payload); assert.match(p.title, /сусіди пишуть/); assert.match(p.body, /: 3\..*ще не підтвердив/);
});
