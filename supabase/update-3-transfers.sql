-- Lets equipment be transferred between bays. Run once in the Supabase SQL Editor.
alter table public.items add column if not exists moved_to text, add column if not exists moved_from text;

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
    returning job, po, bay
  )
  insert into items (bay, bay_label, job, po, added_by, moved_from)
  select p_bay, p_bay, job, po, who.name, bay from gone;
  get diagnostics n = row_count;
  return json_build_object('name', who.name, 'moved', n);
end $$;

revoke execute on function public.move_items(text,uuid[],text) from public, anon;
grant execute on function public.move_items(text,uuid[],text) to authenticated;
