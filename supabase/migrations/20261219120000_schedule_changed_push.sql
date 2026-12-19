-- Пуш «ДТЕК змінив графік»: коли збирач приносить для черги інший графік на сьогодні чи завтра
-- (або вперше з'являється графік на день), кожна збережена адреса з цією чергою й увімкненими
-- сповіщеннями за графіком (push_watch.sched) отримує подію sched_changed. Надсилає її send-push.

-- Порівнює нові рядки графіка з тим, що вже лежить у базі, і створює події. Повертає кількість нових подій.
create or replace function private.schedule_changes(p_region text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  today date := (now() at time zone 'Europe/Kyiv')::date;
  n int := 0; r record; w record; old jsonb; info jsonb;
begin
  -- перший запуск для регіону: порівнювати нема з чим, інакше всі отримали б «новий графік»
  if not exists (select 1 from public.schedule_days where region = p_region and day >= today) then
    return 0;
  end if;
  for r in
    select x->>'group_id' gid, (x->>'day')::date d, x->'hours' hours
    from jsonb_array_elements(p_rows) x
    where (x->>'day')::date between today and today + 1
  loop
    old := null;
    select s.hours into old from public.schedule_days s
      where s.region = p_region and s.group_id = r.gid and s.day = r.d;
    continue when old is not null and old = r.hours;
    for w in
      select distinct pw.region, pw.city, pw.street, pw.house
      from public.push_watch pw
      where pw.region = p_region and pw.sched
        and coalesce(pw.gid, (select h.groups[1] from public.houses h
              where h.region = pw.region and h.city = pw.city and h.street = pw.street and h.house = pw.house)) = r.gid
    loop
      info := jsonb_build_object(
        'gid', r.gid, 'day', r.d, 'when', case when r.d = today then 'сьогодні' else 'завтра' end,
        'new', old is null, 'hours', r.hours,
        'off', (select count(*) from unnest(private.halves(r.hours)) v where v = 1) / 2.0,
        'old_off', case when old is null then null
                   else (select count(*) from unnest(private.halves(old)) v where v = 1) / 2.0 end);
      insert into public.push_events (region, city, street, house, kind, info, dedup)
      values (w.region, w.city, w.street, w.house, 'sched_changed', info,
        -- old → new hours and the moment: a return to earlier hours (A → B → A → B) is a new event each time,
        -- while a repeat of this same call cannot queue it twice
        'chg|' || w.region || '|' || w.city || '|' || w.street || '|' || w.house || '|' || r.gid || '|' || r.d || '|'
          || md5(coalesce(old::text, '') || '>' || r.hours::text) || '|' || extract(epoch from now())::bigint)
      on conflict (dedup) do nothing;
      if found then n := n + 1; end if;
    end loop;
  end loop;
  return n;
end $function$;

revoke all on function private.schedule_changes(text, jsonb) from public, anon, authenticated;

-- Те саме, що й зараз у робочій базі, плюс виклик schedule_changes перед записом і запуск send-push.
-- Збій у пошуку змін не заважає записати графік.
create or replace function public.ingest_schedule(p_token text, p_region text, p_rows jsonb, p_source_update text)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare n int; n_chg int := 0;
begin
  perform private.check_token(p_token);
  begin
    n_chg := private.schedule_changes(p_region, p_rows);
  exception when others then
    raise warning 'schedule_changes failed: %', sqlerrm;
    n_chg := 0;
  end;
  insert into public.schedule_days (region, group_id, group_name, day, hours, source_update, updated_at)
  select p_region, r->>'group_id', r->>'group_name', (r->>'day')::date, r->'hours', p_source_update, now()
  from jsonb_array_elements(p_rows) r
  on conflict (region, group_id, day) do update
    set group_name = excluded.group_name, hours = excluded.hours,
        source_update = excluded.source_update, updated_at = now();
  get diagnostics n = row_count;
  delete from public.schedule_days where region = p_region and day < (now() at time zone 'Europe/Kyiv')::date - 2;
  if n_chg > 0 then
    perform net.http_post(url := 'https://jrureicdkzyhpdebjvhp.supabase.co/functions/v1/send-push',
      body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb);
  end if;
  return n;
end $function$;
