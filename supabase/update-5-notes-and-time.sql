-- Notes on each entry, and keeping the first booked-in date through transfers.
-- Run once in the Supabase SQL Editor.
alter table public.items
  add column if not exists note text,
  add column if not exists note_by text,
  add column if not exists first_in timestamptz;

-- Entries transferred before this update: find when they were first booked in.
with recursive chain as (
  select id, added_at as first_at from public.items where moved_from is null
  union all
  select n.id, c.first_at from chain c
  join public.items o on o.id = c.id
  join public.items n on n.moved_from is not null and n.added_at = o.removed_at
    and n.job = o.job and n.po = o.po and n.bay_label = o.moved_to
)
update public.items i set first_in = c.first_at from chain c
where i.id = c.id and i.moved_from is not null and i.first_in is null;

drop function if exists public.book_in(text,text,text,text);
create or replace function public.book_in(p_pin text, p_bay text, p_job text, p_po text, p_note text default '') returns json
language plpgsql security definer set search_path = public as $$
declare who record;
begin
  select * into who from check_pin(p_pin);
  if who.error is not null then return row_to_json(who); end if;
  if coalesce(trim(p_job),'') = '' or coalesce(trim(p_po),'') = '' or not exists (select 1 from bays where code = p_bay) then
    return json_build_object('error','Check the bay, job number and PO number.');
  end if;
  insert into items (bay, bay_label, job, po, added_by, note, note_by)
  values (p_bay, p_bay, trim(p_job), trim(p_po), who.name,
    nullif(left(trim(p_note),500),''), case when trim(p_note) <> '' then who.name end);
  return json_build_object('name', who.name);
end $$;

create or replace function public.set_note(p_pin text, p_id uuid, p_note text) returns json
language plpgsql security definer set search_path = public as $$
declare who record;
begin
  select * into who from check_pin(p_pin);
  if who.error is not null then return row_to_json(who); end if;
  update items set note = nullif(left(trim(p_note),500),''), note_by = who.name where id = p_id and removed_at is null;
  if not found then return json_build_object('error','That entry is no longer in the bay.'); end if;
  return json_build_object('name', who.name);
end $$;

create or replace function public.move_items(p_pin text, p_ids uuid[], p_bay text) returns json
language plpgsql security definer set search_path = public as $$
declare who record; n int;
begin
  select * into who from check_pin(p_pin);
  if who.error is not null then return row_to_json(who); end if;
  if not exists (select 1 from bays where code = p_bay) then
    return json_build_object('error','Choose the bay to move to.');
  end if;
  -- the old entry is closed and a new one opened, so the history shows the move
  with gone as (
    update items set removed_by = who.name, removed_at = now(), moved_to = p_bay
    where id = any(p_ids) and removed_at is null and bay <> p_bay
    returning job, po, bay, note, note_by, coalesce(first_in, added_at) as first_at
  )
  insert into items (bay, bay_label, job, po, added_by, moved_from, note, note_by, first_in)
  select p_bay, p_bay, job, po, who.name, bay, note, note_by, first_at from gone;
  get diagnostics n = row_count;
  return json_build_object('name', who.name, 'moved', n);
end $$;

revoke execute on function public.book_in(text,text,text,text,text), public.set_note(text,uuid,text), public.move_items(text,uuid[],text) from public, anon;
grant execute on function public.book_in(text,text,text,text,text), public.set_note(text,uuid,text), public.move_items(text,uuid[],text) to authenticated;
