// Логіка send-push без залежностей від Deno, щоб її можна було перевірити тестом (run.test.ts).
// index.ts передає сюди клієнт Supabase і web-push.

const short = (s: string) => s.replace(/^(вул|просп|пров|бульв|бул|пл)\.\s*/, "");

// стан кожної години з ДТЕК → дві півгодини: 0 світло є, 1 вимкнення, 2 можливе вимкнення
const HALF: Record<string, [number, number]> = { yes: [0, 0], no: [1, 1], maybe: [2, 2], first: [1, 0], second: [0, 1], mfirst: [2, 0], msecond: [0, 2] };
const hhmm = (half: number) => `${String(Math.floor(half / 2)).padStart(2, "0")}:${half % 2 ? "30" : "00"}`;
// «08:00–12:00, 18:00–21:30» для півгодин зі станом state
function spans(hours: string[], state: number) {
  const hv = hours.flatMap((s) => HALF[s] || [0, 0]);
  const out: string[] = [];
  for (let i = 0; i < hv.length; i++) {
    if (hv[i] !== state || hv[i - 1] === state) continue;
    let j = i;
    while (j < hv.length && hv[j] === state) j++;
    out.push(`${hhmm(i)}–${hhmm(j)}`);
  }
  return out.join(", ");
}
const hrs = (h: number) => `${String(Math.round(Number(h) * 10) / 10).replace(".", ",")} год`;

export function message(ev: any, label: string) {
  const info = ev.info || {};
  const addr = `${short(ev.street)}${ev.house === "-" ? "" : " " + ev.house}`;
  if (ev.kind === "test")
    return { title: `✅ ${label}: тестове сповіщення`, body: `${addr}. Сповіщення працюють. Це перевірка, світло ніхто не вимикав.` };
  if (ev.kind === "sched_changed") {
    const off = spans(info.hours || [], 1), maybe = spans(info.hours || [], 2);
    let text = off ? `Без світла: ${off}` : "Вимкнень за графіком немає";
    if (maybe) text += `. Можливе вимкнення: ${maybe}`;
    if (info.new) return { title: `📅 ${label}: з'явився графік на ${info.when}`, body: `${addr}. ${text}.` };
    const diff = Number(info.off) === Number(info.old_off) ? "години вимкнень зсунулись"
      : Number(info.off) === 0 ? `було ${hrs(info.old_off)} без світла` : `разом ${hrs(info.off)}, було ${hrs(info.old_off)}`;
    return { title: `📅 ${label}: ДТЕК змінив графік на ${info.when}`, body: `${addr}. ${text} (${diff}).` };
  }
  if (ev.kind === "sched_off")
    return { title: `🔌 ${label}: о ${info.at} вимкнуть світло`, body: `${addr}. За графіком відключення з ${info.at}${info.until ? " до " + info.until : ""}. Зарядіть телефон і павербанк.` };
  if (ev.kind === "sched_maybe")
    return { title: `⚠️ ${label}: о ${info.at} можливе вимкнення`, body: `${addr}. За графіком можливе відключення з ${info.at}${info.until ? " до " + info.until : ""}.` };
  if (ev.kind === "sched_on" && info.late)
    return { title: `💡 ${label}: ДТЕК змінив графік, світло вже мають дати`, body: `${addr}. За оновленим графіком світло з ${info.at}${info.until ? " до " + info.until : ""}. Якщо його немає, відмітьте на сайті.` };
  if (ev.kind === "sched_on")
    return { title: `💡 ${label}: за графіком дають світло`, body: `${addr}. З ${info.at} світло має бути${info.until ? " до " + info.until : ""}. Якщо його немає, відмітьте на сайті.` };
  if (ev.kind === "emergency")
    return { title: `⚡ ${label}: аварійне відключення`, body: `${addr}. ${info.end ? "Орієнтовно до " + info.end + "." : "Час відновлення невідомий."} Графік зараз не діє.` };
  if (ev.kind === "neighbors_off")
    return { title: `👥 ${label}: сусіди пишуть, що світла немає`, body: `${addr}. Відміток «немає» з вашої вулиці: ${info.n}. За графіком світло має бути, ДТЕК аварію ще не підтвердив.` };
  if (ev.kind === "planned")
    return { title: `🔧 ${label}: планові роботи`, body: `${addr}. ${info.start ? "З " + info.start : ""}${info.end ? " до " + info.end : ""}.` };
  if (ev.kind === "emergency_end")
    return { title: `⚡ ${label}: аварія, новий час відновлення`, body: `${addr}. ДТЕК орієнтує на ${info.end}${info.old_end ? `, раніше було ${info.old_end}` : ""}.` };
  if (ev.kind === "restored") {
    // аварії вже немає, але за графіком світла зараз може не бути
    if (info.sched?.state === 1)
      return { title: `✅ ${label}: аварію усунули`, body: `${addr}. За графіком зараз вимкнення${info.sched.until ? ` до ${info.sched.until}` : ""}. Якщо світло є, відмітьте на сайті.` };
    return { title: `💡 ${label}: аварію усунули`, body: `${addr}. Світло вже має бути, діє звичайний графік. Якщо його немає, відмітьте на сайті.` };
  }
  return null;
}

// доставка й повтори
export const BACKOFF_MIN = [1, 5, 15];          // хвилин до 1-го, 2-го і 3-го повтору
export const MAX_ATTEMPTS = BACKOFF_MIN.length + 1;

// 404/410: підписки більше немає; 429, 5xx і обрив з'єднання (немає коду): варто повторити; решта 4xx: ні
export function classify(e: any): "gone" | "retry" | "fail" {
  const c = Number(e?.statusCode) || 0;
  if (c === 404 || c === 410) return "gone";
  if (c === 0 || c === 429 || c >= 500) return "retry";
  return "fail";
}
const errText = (e: any) => `${e?.statusCode || ""} ${String(e?.body || e?.message || e).slice(0, 200)}`.trim();
const minutes = (n: number) => n * 60_000;

export async function run(sb: any, webpush: any, now: () => Date = () => new Date()) {
  const { data: cfg, error: cerr } = await sb.from("push_config").select("*").eq("id", 1).single();
  if (cerr || !cfg) return { status: 500, body: { error: "no push config" } };
  webpush.setVapidDetails(cfg.subject, cfg.public_key, cfg.private_key);

  let sent = 0, failed = 0, gone = 0, skipped = 0, queued = 0, retried = 0, retry_sent = 0, dropped = 0;
  const errors: string[] = [];

  // 1. new events
  const { data: events, error: eerr } = await sb.from("push_events").select("*").is("sent_at", null).order("id").limit(100);
  if (eerr) return { status: 500, body: { error: `push_events: ${eerr.message}` } };
  for (const ev of events || []) {
    // claim the event first so a parallel call does not send it twice
    const { data: claimed } = await sb.from("push_events").update({ sent_at: now().toISOString() })
      .eq("id", ev.id).is("sent_at", null).select("id");
    if (!claimed?.length) continue;
    const isSched = String(ev.kind).startsWith("sched_");
    const isChange = ev.kind === "sched_changed";
    const ttl = isChange ? 3 * 3600 : isSched ? 1800 : ev.kind === "neighbors_off" ? 3600 : 6 * 3600;
    const urgency = ["emergency", "neighbors_off", "sched_off"].includes(ev.kind) ? "high" : "normal";
    const expires = Date.parse(ev.created_at || now().toISOString()) + ttl * 1000;
    const { data: watches } = await sb.from("push_watch")
      .select("label, gid, sched, sub:push_subs(id, endpoint, p256dh, auth)")
      .eq("region", ev.region).eq("city", ev.city).eq("street", ev.street).eq("house", ev.house);
    for (const w of (watches || []) as any[]) {
      const s = w.sub;
      if (!s) continue;
      // schedule reminders and change notices go only to those who follow that queue and did not turn them off
      if (isSched && (w.sched === false || (w.gid && ev.info?.gid && w.gid !== ev.info.gid))) { skipped++; continue; }
      const m = message(ev, w.label);
      if (!m) { skipped++; continue; }
      // a change notice gets its own tag so it does not replace a reminder still on the screen
      const tag = `${ev.city}|${ev.street}|${ev.house}` + (isChange ? `|chg|${ev.info?.day || ""}` : "");
      const payload = JSON.stringify({ ...m, url: "/", tag });
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: ttl, urgency });
        sent++;
      } catch (e: any) {
        const kind = classify(e);
        if (kind === "gone") { await sb.from("push_subs").delete().eq("id", s.id); gone++; continue; }
        failed++; errors.push(errText(e));
        const next = now().getTime() + minutes(BACKOFF_MIN[0]);
        if (kind === "retry" && next < expires) {
          await sb.from("push_retries").upsert({
            event_id: ev.id, sub_id: s.id, payload, urgency, attempts: 1,
            next_at: new Date(next).toISOString(), expires_at: new Date(expires).toISOString(), last_error: errText(e),
          }, { onConflict: "event_id,sub_id", ignoreDuplicates: true });
          queued++;
        }
      }
    }
  }

  // 2. retries that are due
  const { data: due, error: rerr } = await sb.from("push_retries")
    .select("*, sub:push_subs(id, endpoint, p256dh, auth)").lte("next_at", now().toISOString()).order("next_at").limit(100);
  if (rerr) errors.push(`push_retries: ${rerr.message}`);
  for (const r of due || []) {
    const key = (q: any) => q.eq("event_id", r.event_id).eq("sub_id", r.sub_id);
    const left = Date.parse(r.expires_at) - now().getTime();
    if (!r.sub || left <= 0) { await key(sb.from("push_retries").delete()); dropped++; continue; }
    // claim: move next_at forward so a parallel call skips this row
    const { data: claimed } = await key(sb.from("push_retries").update({ next_at: new Date(now().getTime() + minutes(5)).toISOString() }))
      .eq("next_at", r.next_at).select("event_id");
    if (!claimed?.length) continue;
    retried++;
    try {
      await webpush.sendNotification({ endpoint: r.sub.endpoint, keys: { p256dh: r.sub.p256dh, auth: r.sub.auth } }, r.payload,
        { TTL: Math.max(60, Math.floor(left / 1000)), urgency: r.urgency });
      await key(sb.from("push_retries").delete());
      retry_sent++;
    } catch (e: any) {
      const kind = classify(e);
      if (kind === "gone") { await sb.from("push_subs").delete().eq("id", r.sub.id); gone++; continue; }
      errors.push(errText(e));
      const attempts = Number(r.attempts) + 1;
      const next = now().getTime() + minutes(BACKOFF_MIN[attempts - 1] ?? 0);
      if (kind === "retry" && attempts < MAX_ATTEMPTS && next < Date.parse(r.expires_at)) {
        await key(sb.from("push_retries").update({ attempts, next_at: new Date(next).toISOString(), last_error: errText(e) }));
      } else {
        await key(sb.from("push_retries").delete());
        dropped++;
      }
    }
  }

  return { status: 200, body: { events: events?.length || 0, sent, failed, gone, skipped, queued, retried, retry_sent, dropped, errors } };
}
