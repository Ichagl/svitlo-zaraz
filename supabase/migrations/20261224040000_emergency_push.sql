-- Сповіщення про аварії: зміна часу відновлення, без суперечливих нагадувань за графіком під час аварії,
-- і чесний текст, коли аварію усунули, а за графіком зараз вимкнення.

-- «07:50 18.12.2026» → timestamp; null, якщо формат інший
create or replace function private.dtek_ts(p text)
returns timestamp
language plpgsql
immutable
set search_path to ''
as $function$
begin
  if p !~ '^\s*\d{1,2}:\d{2}\s+\d{2}\.\d{2}\.\d{4}\s*$' then return null; end if;
  return to_timestamp(trim(p), 'HH24:MI DD.MM.YYYY')::timestamp;
exception when others then return null;
end $function$;

create or replace function private.is_emergency(p_outage jsonb)
returns boolean
language sql
immutable
set search_path to ''
as $function$ select coalesce(p_outage->>'reason' ~* '(екстрен|аварій)', false) $function$;

-- Чи триває аварія за адресою за свіжими (до години) даними ДТЕК
create or replace function private.live_emergency(p_region text, p_city text, p_street text, p_house text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (select 1 from public.houses h
    where h.region = p_region and h.city = p_city and h.street = p_street and h.house = p_house
      and h.fetched_at > now() - interval '1 hour' and private.is_emergency(h.outage))
$function$;

-- Стан черги за графіком просто зараз: {"state": 0|1|2, "until": "07:00"}; null, якщо графіка немає
create or replace function private.sched_now(p_region text, p_gid text, p_now timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare k timestamp := p_now at time zone 'Europe/Kyiv'; hv int[]; d1 int[]; i int; j int; u text;
begin
  select private.halves(hours) into hv from public.schedule_days where region = p_region and group_id = p_gid and day = k::date;
  if hv is null then return null; end if;
  select private.halves(hours) into d1 from public.schedule_days where region = p_region and group_id = p_gid and day = k::date + 1;
  hv := hv || coalesce(d1, '{}');
  i := 1 + floor(extract(epoch from k - k::date::timestamp) / 1800)::int;
  for j in i + 1 .. array_length(hv, 1) loop
    if hv[j] <> hv[i] then u := to_char(k::date + (j - 1) * interval '30 minutes', 'HH24:MI'); exit; end if;
  end loop;
  return jsonb_build_object('state', hv[i], 'until', u);
end $function$;

revoke all on function private.dtek_ts(text), private.is_emergency(jsonb), private.live_emergency(text, text, text, text),
  private.sched_now(text, text, timestamptz) from public, anon, authenticated;

create or replace function public.ingest_houses(p_token text, p_region text, p_city text, p_street text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare n int; v_old jsonb; v_events int := 0;
begin
  perform private.check_token(p_token);
  select jsonb_object_agg(house, coalesce(outage, 'null'::jsonb)) into v_old
    from public.houses where region = p_region and city = p_city and street = p_street;

  -- порожня відповідь ДТЕК для відомої вулиці — збій: не стираємо будинки, інакше загубимо аварію
  if v_old is not null and jsonb_array_length(p_rows) = 0 then
    update public.street_requests set status = 'done', processed_at = now(), error = 'empty answer, kept previous houses'
     where region = p_region and city = p_city and street = p_street;
    return 0;
  end if;

  delete from public.houses where region = p_region and city = p_city and street = p_street;
  insert into public.houses (region, city, street, house, groups, outage, fetched_at)
  select p_region, p_city, p_street, r->>'house',
         coalesce(array(select jsonb_array_elements_text(r->'groups')), '{}'),
         nullif(r->'outage', 'null'::jsonb), now()
  from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  update public.street_requests set status = 'done', processed_at = now(), error = null
   where region = p_region and city = p_city and street = p_street;

  if v_old is not null then
    with c as (
      select r->>'house' as house, r->'groups'->>0 as gid,
             nullif(r->'outage', 'null'::jsonb) as nw,
             nullif(v_old->(r->>'house'), 'null'::jsonb) as od
      from jsonb_array_elements(p_rows) r
      where exists (select 1 from public.push_watch w where w.region = p_region and w.city = p_city and w.street = p_street and w.house = r->>'house')
    ), k as (
      select house, gid, nw, od,
        case
          when private.is_emergency(nw) and (not private.is_emergency(od) or od->>'start' is distinct from nw->>'start') then 'emergency'
          -- та сама аварія, але час відновлення зсунувся щонайменше на 15 хвилин або з'явився вперше
          when private.is_emergency(nw) and private.dtek_ts(nw->>'end') is not null
               and (private.dtek_ts(od->>'end') is null
                    or abs(extract(epoch from private.dtek_ts(nw->>'end') - private.dtek_ts(od->>'end'))) >= 900) then 'emergency_end'
          when nw is not null and coalesce((nw->>'planned')::boolean, false)
               and (od is null or od->>'start' is distinct from nw->>'start') then 'planned'
          when private.is_emergency(od) and not private.is_emergency(nw) then 'restored'
        end as kind
      from c
    )
    insert into public.push_events (region, city, street, house, kind, info, dedup)
    select p_region, p_city, p_street, house, kind,
           case kind
             when 'emergency_end' then nw || jsonb_build_object('old_end', od->>'end')
             when 'restored' then od || jsonb_build_object('sched', private.sched_now(p_region, gid))
             else nw end,
           concat_ws('|', p_region, p_city, p_street, house, kind, coalesce(nw->>'start', od->>'start', ''),
             case when kind = 'emergency_end' then coalesce(od->>'end', '') || '>' || (nw->>'end') end)
    from k where kind is not null
    on conflict (dedup) do nothing;
    get diagnostics v_events = row_count;
    if v_events > 0 then
      perform net.http_post(
        url := 'https://jrureicdkzyhpdebjvhp.supabase.co/functions/v1/send-push',
        body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb);
    end if;
  end if;
  return n;
end $function$;

-- Нагадування за графіком. Єдина зміна: мовчимо про адреси, де просто зараз аварія.
create or replace function private.schedule_notify(p_now timestamp with time zone default now(), p_dry boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  now_k timestamp := date_trunc('minute', p_now at time zone 'Europe/Kyiv');
  today date := (p_now at time zone 'Europe/Kyiv')::date;
  n int := 0; out jsonb := '[]'; w record; hv int[]; d0 int[]; d1 int[]; i int; j int; at_k timestamp; kind text; until_k timestamp; info jsonb;
begin
  for w in
    select distinct pw.region, pw.city, pw.street, pw.house,
      coalesce(pw.gid, (select h.groups[1] from public.houses h where h.region = pw.region and h.city = pw.city and h.street = pw.street and h.house = pw.house)) gid
    from public.push_watch pw where pw.sched
  loop
    continue when w.gid is null or private.live_emergency(w.region, w.city, w.street, w.house);
    d0 := null; hv := null; d1 := null;
    select private.halves(hours) into d0 from public.schedule_days where region = w.region and group_id = w.gid and day = today - 1;
    select private.halves(hours) into hv from public.schedule_days where region = w.region and group_id = w.gid and day = today;
    continue when hv is null;
    select private.halves(hours) into d1 from public.schedule_days where region = w.region and group_id = w.gid and day = today + 1;
    hv := array[coalesce(d0[48], hv[1])] || hv || coalesce(d1, '{}');
    for i in 2 .. array_length(hv, 1) loop
      continue when hv[i] = hv[i-1];
      at_k := today + (i - 2) * interval '30 minutes';
      kind := null;
      if hv[i] in (1, 2) and hv[i-1] = 0 and at_k > now_k and at_k <= now_k + interval '15 minutes' then
        kind := case hv[i] when 1 then 'sched_off' else 'sched_maybe' end;
      elsif hv[i] = 0 and hv[i-1] in (1, 2) and at_k > now_k - interval '90 minutes' and at_k <= now_k
            -- only the latest power-on, and only while the schedule still says power now
            and hv[least(array_length(hv, 1), 2 + floor(extract(epoch from now_k - today::timestamp) / 1800)::int)] = 0 then
        kind := 'sched_on';
      end if;
      continue when kind is null;
      until_k := null;
      for j in i + 1 .. array_length(hv, 1) loop
        if (kind = 'sched_on' and hv[j] <> 0) or (kind <> 'sched_on' and hv[j] = 0) then
          until_k := today + (j - 2) * interval '30 minutes'; exit;
        end if;
      end loop;
      info := jsonb_build_object('gid', w.gid, 'at', to_char(at_k, 'HH24:MI'), 'until', to_char(until_k, 'HH24:MI'),
        'late', kind = 'sched_on' and at_k < now_k - interval '5 minutes');
      if p_dry then
        out := out || jsonb_build_object('street', w.street, 'house', w.house, 'kind', kind, 'info', info);
        continue;
      end if;
      insert into public.push_events (region, city, street, house, kind, info, dedup)
      values (w.region, w.city, w.street, w.house, kind, info,
        'sched|' || w.region || '|' || w.city || '|' || w.street || '|' || w.house || '|' || w.gid || '|' || to_char(at_k, 'YYYY-MM-DD HH24:MI'))
      on conflict (dedup) do nothing;
      if found then n := n + 1; end if;
    end loop;
  end loop;
  if n > 0 then
    perform net.http_post(url := 'https://jrureicdkzyhpdebjvhp.supabase.co/functions/v1/send-push',
      body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
  return case when p_dry then out else to_jsonb(n) end;
end $function$;
