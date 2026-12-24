-- Захист від накручування відміток і зловживання підписками.
-- Сигнатури функцій не змінюються, тож стара версія сайту працює далі.

-- 1. Код інтернет-з'єднання замість IP: sha256 з випадковою сіллю, яка не залишає базу.
create table if not exists private.app_salt (id int primary key default 1 check (id = 1), salt text not null);
insert into private.app_salt (salt) values (gen_random_uuid()::text || gen_random_uuid()::text) on conflict do nothing;
revoke all on private.app_salt from public, anon, authenticated;

create or replace function private.client_code()
returns text
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare h json; ip text; a inet;
begin
  h := nullif(current_setting('request.headers', true), '')::json;
  -- cf-connecting-ip ставить Cloudflare, відвідувач не може його підмінити
  ip := coalesce(h->>'cf-connecting-ip', trim(split_part(h->>'x-forwarded-for', ',', 1)));
  if ip is null or ip = '' then return null; end if;
  begin
    a := ip::inet;
    if family(a) = 6 then ip := network(set_masklen(a, 64))::text; end if;  -- одному дому дають цілу мережу /64
  exception when others then null;
  end;
  return encode(sha256(convert_to((select salt from private.app_salt) || ip, 'UTF8')), 'hex');
end $function$;
revoke all on function private.client_code() from public, anon, authenticated;

-- 2. Лічильник спроб.
create table if not exists private.rate_hits (
  kind text not null, code text not null, slot timestamptz not null, n int not null default 1,
  primary key (kind, code, slot)
);
create index if not exists rate_hits_slot on private.rate_hits (slot);
revoke all on private.rate_hits from public, anon, authenticated;

create or replace function private.rate_limit(p_kind text, p_max int, p_window interval)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare c text := private.client_code(); used int;
begin
  if c is null then return; end if;
  insert into private.rate_hits as r (kind, code, slot)
  values (p_kind, c, date_bin(p_window, now(), 'epoch'::timestamptz))
  on conflict (kind, code, slot) do update set n = r.n + 1
  returning r.n into used;
  if used > p_max then
    raise sqlstate 'PT429' using message = 'too many requests';  -- PostgREST відповідає HTTP 429
  end if;
end $function$;
revoke all on function private.rate_limit(text, int, interval) from public, anon, authenticated;

-- 3. Відмітки: з одного з'єднання рахується лише остання відповідь.
alter table public.reports add column if not exists voter text;

create or replace function public.report_power2(p_region text, p_group text, p_city text, p_street text, p_has_power boolean)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if length(p_region) > 40 or length(p_group) > 40 or length(coalesce(p_city,'')) > 120 or length(coalesce(p_street,'')) > 160
     or p_has_power is null then
    raise exception 'bad input';
  end if;
  perform private.rate_limit('report', 10, interval '10 minutes');
  if not exists (select 1 from public.schedule_days where region = p_region and group_id = p_group) then
    raise exception 'unknown group';
  end if;
  if p_street is not null and not exists (select 1 from public.streets where region = p_region and city = p_city and street = p_street) then
    p_city := null; p_street := null;
  end if;
  insert into public.reports (region, group_id, city, street, has_power, voter)
  values (p_region, p_group, case when p_street is null then null else p_city end, p_street, p_has_power, private.client_code());
end $function$;

create or replace function public.power_reports2(p_region text, p_group text, p_city text, p_street text)
returns table(street_yes bigint, street_no bigint, group_yes bigint, group_no bigint)
language sql
stable security definer
set search_path to ''
as $function$
  with r as (
    select id, group_id, city, street, has_power, created_at, coalesce(voter, 'id' || id) who
    from public.reports
    where region = p_region and created_at > now() - interval '30 minutes'
      and (group_id = p_group or (city = p_city and street = p_street))
  ), s as (
    select distinct on (who) has_power from r where city = p_city and street = p_street order by who, created_at desc, id desc
  ), g as (
    select distinct on (who) has_power from r where group_id = p_group order by who, created_at desc, id desc
  )
  select (select count(*) from s where has_power), (select count(*) from s where not has_power),
         (select count(*) from g where has_power), (select count(*) from g where not has_power);
$function$;

-- Старі функції обходили б ліміт, а сайт ними вже не користується.
drop function if exists public.report_power(text, text, boolean);
drop function if exists public.power_reports(text, text);

-- 4. Підписки: лише справжні служби сповіщень і не більше 30 збережень на годину з одного з'єднання.
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_watch jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare v_id uuid; n int;
begin
  if p_endpoint is null or p_p256dh is null or p_auth is null
     or p_endpoint !~ '^https://(fcm\.googleapis\.com|android\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/'
     or length(p_endpoint) > 1000 or length(p_p256dh) > 200 or length(p_auth) > 100 then
    raise exception 'bad subscription';
  end if;
  perform private.rate_limit('push', 30, interval '1 hour');
  insert into public.push_subs (endpoint, p256dh, auth) values (p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now()
  returning id into v_id;
  delete from public.push_watch where sub_id = v_id;
  insert into public.push_watch (sub_id, region, city, street, house, label, gid, sched)
  select v_id, w->>'region', w->>'city', w->>'street', w->>'house', left(coalesce(nullif(w->>'label',''), 'Адреса'), 30),
         left(nullif(w->>'gid',''), 40), coalesce((w->>'sched')::boolean, true)
  from (select w from jsonb_array_elements(p_watch) w limit 5) x
  where length(w->>'house') <= 40
    and exists (select 1 from public.streets s where s.region = w->>'region' and s.city = w->>'city' and s.street = w->>'street')
  on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then delete from public.push_subs where id = v_id; end if;
  return n;
end $function$;

-- 5. Коди з'єднань довго не зберігаємо.
create or replace function private.forget_codes()
returns void
language sql
security definer
set search_path to ''
as $function$
  update public.reports set voter = null where voter is not null and created_at < now() - interval '1 day';
  delete from private.rate_hits where slot < now() - interval '1 day';
$function$;
revoke all on function private.forget_codes() from public, anon, authenticated;
select cron.schedule('forget-codes', '17 * * * *', 'select private.forget_codes()');

-- 6. Другий замок: відвідувачі не мають прямих прав на запис, а службові таблиці не читають узагалі.
revoke insert, update, delete, truncate, references, trigger
  on public.meta, public.schedule_days, public.streets, public.houses, public.street_requests from anon, authenticated;
revoke all on public.reports, public.push_config, public.push_events, public.push_subs, public.push_watch from anon, authenticated;

-- 7. Зайвий індекс-двійник і відсутній індекс для зовнішнього ключа.
drop index if exists public.reports_group_idx;
create index if not exists push_retries_sub_id on public.push_retries (sub_id);
