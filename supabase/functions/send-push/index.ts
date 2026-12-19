// Надсилає пуш-сповіщення за збереженими адресами: аварії, планові роботи, відновлення світла,
// вимкнення і ввімкнення за графіком, а також зміну графіка ДТЕК. Бере ненадіслані події з push_events,
// а пуші, які не дійшли через тимчасову помилку, пробує ще раз (push_retries). Логіка в run.ts.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { run } from "./run.ts";

Deno.serve(async () => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { status, body } = await run(sb, webpush);
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
});
