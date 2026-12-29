// Запускає збирач у GitHub Actions, коли відвідувач обрав вулицю, якої ще немає в базі.
// Не частіше ніж раз на 5 хвилин: збирач і так працює кожні 10 хвилин, а часті запуски
// ДТЕК сприймає як бота. Тригер на street_requests викликає цю функцію для кожного рядка,
// і кілька викликів приходять одночасно, тож право на запуск береться одним атомарним update.
import { createClient } from "jsr:@supabase/supabase-js@2";

const MIN_GAP_MS = 5 * 60_000;

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async () => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // tolerate stray spaces, quotes or line breaks around a pasted token
  const token = (Deno.env.get("GITHUB_TOKEN") || "").trim().replace(/^["']|["']$/g, "").trim();
  if (!token) return json({ error: "GITHUB_TOKEN is not set" }, 500);
  const shape = { prefix: token.slice(0, 11), length: token.length };

  // claim the slot: only one of the calls that arrive together gets a row back
  const now = new Date().toISOString();
  const cutoff = new Date(Date.now() - MIN_GAP_MS).toISOString();
  await sb.from("meta").upsert({ key: "dispatch", value: {}, updated_at: "1970-01-01T00:00:00Z" }, { onConflict: "key", ignoreDuplicates: true });
  const { data: claimed, error } = await sb.from("meta")
    .update({ value: { at: now, status: "sending" }, updated_at: now })
    .eq("key", "dispatch").lt("updated_at", cutoff).select("key");
  if (error) return json({ error: error.message }, 500);
  if (!claimed?.length) return json({ skipped: true });

  const r = await fetch(
    "https://api.github.com/repos/Ichagl/svitlo-zaraz/actions/workflows/scrape.yml/dispatches",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "svitlo-zaraz",
      },
      body: JSON.stringify({ ref: "main" }),
    },
  );
  const detail = r.ok ? "" : (await r.text()).slice(0, 300);
  await sb.from("meta").upsert({ key: "dispatch", value: { at: now, status: r.status, detail, token: r.ok ? undefined : shape }, updated_at: now });
  return json({ status: r.status });
});
