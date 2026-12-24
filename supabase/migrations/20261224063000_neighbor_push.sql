-- Сповіщення від сусідів: кілька людей з вулиці відмітили «світла немає», хоча за графіком воно є.
-- Умови: 3+ різні з'єднання за 30 хв з тієї самої вулиці й черги, «немає» більш ніж удвічі більше за «є»,
-- ДТЕК нічого не повідомив, і це не похибка на межі графіка. Не частіше ніж раз на 4 години на адресу.

-- Поточний проміжок графіка черги: стан (0 є, 1 немає, 2 можливо), коли почався і коли закінчиться (київський час)
create or replace function private.sched_span(p_region text, p_gid text, p_now timestamptz default now())
returns table(state int, since timestamp, till timestamp)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare k timestamp := p_now at time zone 'Europe/Kyiv'; d date := k::date; h0 int[]; h1 int[]; h2 int[]; hv int[]; base timestamp; i int; a int; b int;
begin
  select private.halves(hours) into h1 from public.schedule_days where region = p_region and group_id = p_gid and day = d;
  if h1 is null then return; end if;
  select private.halves(hours) into h0 from public.schedule_days where region = p_region and group_id = p_gid and day = d - 1;
  select private.halves(hours) into h2 from public.schedule_days where region = p_region and group_id = p_gid and day = d + 1;
  base := case when h0 is null then d else d - 1 end;
  hv := coalesce(h0, '{}') || h1 || coalesce(h2, '{}');
  i := 1 + floor(extract(epoch from k - base) / 1800)::int;
  a := i; while a > 1 and hv[a - 1] = hv[i] loop a := a - 1; end loop;
  b := i; while b < array_length(hv, 1) and hv[b + 1] = hv[i] loop b := b + 1; end loop;
  return query select hv[i], base + (a - 1) * interval '30 minutes', base + b * interval '30 minutes';
end $function$;

create or replace function private.neighbor_check(p_region text, p_city text, p_street text, p_group text)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare s record; from_ts timestamptz; k timestamp := now() at time zone 'Europe/Kyiv'; v_no int; v_yes int; n int; names text[];
begin
  select * into s from private.sched_span(p_region, p_group);
  -- світло має бути вже щонайменше 15 хв і ще щонайменше 10 хв: на межі графіка ДТЕК часто запізнюється або поспішає
  if s.state is distinct from 0 or k < s.since + interval '15 minutes' or k > s.till - interval '10 minutes' then return 0; end if;
  -- одна вулиця буває в ДТЕК під кількома написаннями
  names := array(select private.street_variants(p_region, p_city, p_street)) || p_street;
  from_ts := greatest(now() - interval '30 minutes', (s.since + interval '15 minutes') at time zone 'Europe/Kyiv');

  select count(*) filter (where not has_power), count(*) filter (where has_power) into v_no, v_yes
  from (select distinct on (voter) has_power from public.reports
        where region = p_region and city = p_city and street = any (names) and group_id = p_group
          and voter is not null and created_at >= from_ts
        order by voter, created_at desc, id desc) v;
  if v_no < 3 or v_no <= 2 * v_yes then return 0; end if;

  insert into public.push_events (region, city, street, house, kind, info, dedup)
  select distinct p_region, p_city, w.street, w.house, 'neighbors_off', jsonb_build_object('n', v_no, 'gid', p_group),
         concat_ws('|', 'neighbors', p_region, p_city, w.street, w.house, floor(extract(epoch from now()) / 14400))
  from public.push_watch w
  left join public.houses h on h.region = w.region and h.city = w.city and h.street = w.street and h.house = w.house
  where w.region = p_region and w.city = p_city and w.street = any (names)
    and coalesce(w.gid, h.groups[1]) = p_group
    -- ДТЕК уже щось повідомив за цією адресою: про це є власне сповіщення
    and not (h.outage is not null and h.fetched_at > now() - interval '1 hour')
    and not exists (select 1 from public.push_events e where e.region = w.region and e.city = w.city and e.street = w.street
                    and e.house = w.house and e.kind = 'neighbors_off' and e.created_at > now() - interval '4 hours')
  on conflict (dedup) do nothing;
  get diagnostics n = row_count;
  if n > 0 then
    perform net.http_post(url := 'https://jrureicdkzyhpdebjvhp.supabase.co/functions/v1/send-push',
      body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
  return n;
end $function$;
revoke all on function private.sched_span(text, text, timestamptz), private.neighbor_check(text, text, text, text) from public, anon, authenticated;

-- Відмітка: те саме, плюс перевірка сусідів. Збій перевірки не заважає зберегти відмітку.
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
  if p_street is not null and not p_has_power then
    begin
      perform private.neighbor_check(p_region, p_city, p_street, p_group);
    exception when others then
      raise warning 'neighbor_check failed: %', sqlerrm;
    end;
  end if;
end $function$;

-- «Ваша вулиця» рахує лише ту саму чергу: сусід з іншої черги може бути без світла за графіком.
create or replace function public.power_reports2(p_region text, p_group text, p_city text, p_street text)
returns table(street_yes bigint, street_no bigint, group_yes bigint, group_no bigint)
language sql
stable security definer
set search_path to ''
as $function$
  with r as (
    select id, city, street, has_power, created_at, coalesce(voter, 'id' || id) who
    from public.reports
    where region = p_region and group_id = p_group and created_at > now() - interval '30 minutes'
  ), s as (
    select distinct on (who) has_power from r where city = p_city and (street = p_street or street in (select private.street_variants(p_region, p_city, p_street))) order by who, created_at desc, id desc
  ), g as (
    select distinct on (who) has_power from r order by who, created_at desc, id desc
  )
  select (select count(*) from s where has_power), (select count(*) from s where not has_power),
         (select count(*) from g where has_power), (select count(*) from g where not has_power);
$function$;
