-- Повторна спроба для пушів, які не дійшли: коли сервіс пушів браузера відповідає 429 або 5xx
-- чи з'єднання обривається, send-push записує пару «подія + підписка» сюди й пробує ще раз
-- через 1, 5 і 15 хвилин, поки сповіщення не застаріло (TTL події). Відповіді 404/410 і далі
-- видаляють підписку, інші помилки 4xx не повторюються.

create table if not exists public.push_retries (
  event_id bigint not null references public.push_events(id) on delete cascade,
  sub_id uuid not null references public.push_subs(id) on delete cascade,
  payload text not null,
  urgency text not null default 'normal',
  attempts int not null default 1,          -- скільки спроб уже було, разом із першою
  next_at timestamptz not null,
  expires_at timestamptz not null,          -- після цього сповіщення вже не має сенсу
  last_error text,
  created_at timestamptz not null default now(),
  primary key (event_id, sub_id)
);
create index if not exists push_retries_next_at on public.push_retries (next_at);
alter table public.push_retries enable row level security;   -- без політик: доступ лише через service role
revoke all on public.push_retries from anon, authenticated;

-- Раз на хвилину: якщо є повтори, яким настав час, будить send-push.
create or replace function private.push_retry_kick()
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  delete from public.push_retries where expires_at < now();
  if exists (select 1 from public.push_retries where next_at <= now()) then
    perform net.http_post(url := 'https://jrureicdkzyhpdebjvhp.supabase.co/functions/v1/send-push',
      body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
end $function$;
revoke all on function private.push_retry_kick() from public, anon, authenticated;

select cron.schedule('push-retry', '* * * * *', 'select private.push_retry_kick()');
