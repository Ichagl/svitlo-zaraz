// Надсилає пуш-сповіщення за збереженими адресами: аварії, планові роботи, відновлення світла,
// вимкнення і ввімкнення за графіком, а також зміну графіка ДТЕК. Бере ненадіслані події з push_events.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "jsr:@supabase/supabase-js@2";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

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

function message(ev: any, label: string) {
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
  if (ev.kind === "planned")
    return { title: `🔧 ${label}: планові роботи`, body: `${addr}. ${info.start ? "З " + info.start : ""}${info.end ? " до " + info.end : ""}.` };
  if (ev.kind === "restored")
    return { title: `💡 ${label}: світло повернули`, body: `${addr}. Аварійне відключення завершено, діє звичайний графік.` };
  return null;
}

Deno.serve(async () => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: cfg, error: cerr } = await sb.from("push_config").select("*").eq("id", 1).single();
  if (cerr || !cfg) return json({ error: "no push config" }, 500);
  webpush.setVapidDetails(cfg.subject, cfg.public_key, cfg.private_key);

  const { data: events, error: eerr } = await sb.from("push_events").select("*").is("sent_at", null).order("id").limit(100);
  if (eerr) return json({ error: `push_events: ${eerr.message}` }, 500);
  let sent = 0, failed = 0, gone = 0, skipped = 0;
  const errors: string[] = [];
  for (const ev of events || []) {
    // claim the event first so a parallel call does not send it twice
    const { data: claimed } = await sb.from("push_events").update({ sent_at: new Date().toISOString() })
      .eq("id", ev.id).is("sent_at", null).select("id");
    if (!claimed?.length) continue;
    const isSched = String(ev.kind).startsWith("sched_");
    const isChange = ev.kind === "sched_changed";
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
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload,
          { TTL: isChange ? 3 * 3600 : isSched ? 1800 : 6 * 3600, urgency: ev.kind === "emergency" || ev.kind === "sched_off" ? "high" : "normal" });
        sent++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) { await sb.from("push_subs").delete().eq("id", s.id); gone++; }
        else { failed++; errors.push(`${e?.statusCode || ""} ${String(e?.body || e?.message || e).slice(0, 200)}`); }
      }
    }
  }
  return json({ events: events?.length || 0, sent, failed, gone, skipped, errors });
});
