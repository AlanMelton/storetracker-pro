-- StoreTracker Pro database. Run once in Supabase: SQL Editor > New query > paste > Run.
create extension if not exists pgcrypto with schema extensions;

-- Who may use the app at all. role: 'admin' (setup + stock) or 'device' (stock only).
create table public.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin','device'))
);
create table public.bays (
  code text primary key check (code ~ '^[A-Z0-9-]{1,20}$'),
  size text not null check (size in ('XS','S','M','L','XL')),
  rack text not null check (length(trim(rack)) between 1 and 40)
);
create table public.people (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 60),
  pin_hash text not null
);
create unique index people_name on public.people (lower(name));
create table public.items (
  id uuid primary key default gen_random_uuid(),
  bay text not null references public.bays(code) on update cascade,
  job text not null check (length(job) between 1 and 40),
  po text not null check (length(po) between 1 and 40),
  added_by text not null,
  added_at timestamptz not null default now(),
  removed_by text,
  removed_at timestamptz
);
create index items_active on public.items (bay) where removed_at is null;
create index items_removed on public.items (removed_at desc);
create table public.settings (
  id int primary key check (id = 1),
  data jsonb not null default '{}' check (pg_column_size(data) < 300000)
);
insert into public.settings (id) values (1);
create table public.pin_failures (user_id uuid not null, at timestamptz not null default now());

alter table public.members enable row level security;
alter table public.bays enable row level security;
alter table public.people enable row level security;
alter table public.items enable row level security;
alter table public.settings enable row level security;
alter table public.pin_failures enable row level security;

create function public.my_role() returns text language sql stable security definer set search_path = public
as $$ select role from members where user_id = auth.uid() $$;

-- Deleting a bay keeps its history, so bays with history are detached first.
alter table public.items alter column bay drop not null;
alter table public.items add column bay_label text;
alter table public.items drop constraint items_bay_fkey;
alter table public.items add constraint items_bay_fkey foreign key (bay) references public.bays(code) on delete set null;
alter table public.items add constraint items_active_needs_bay check (removed_at is not null or bay is not null);

create policy bays_read on public.bays for select to authenticated using (my_role() is not null);
create policy bays_add on public.bays for insert to authenticated with check (my_role() = 'admin');
create policy bays_edit on public.bays for update to authenticated using (my_role() = 'admin') with check (my_role() = 'admin');
create policy bays_del on public.bays for delete to authenticated using (my_role() = 'admin');
create policy people_read on public.people for select to authenticated using (my_role() = 'admin');
create policy people_del on public.people for delete to authenticated using (my_role() = 'admin');
create policy items_read on public.items for select to authenticated using (my_role() is not null);
create policy settings_read on public.settings for select to authenticated using (my_role() is not null);
create policy settings_edit on public.settings for update to authenticated using (my_role() = 'admin') with check (my_role() = 'admin');

-- Checks a PIN. Returns the person's name, or an error. Five wrong tries locks that sign-in for 5 minutes.
create function public.check_pin(p_pin text, out name text, out error text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  if my_role() is null then error := 'This sign-in has no access.'; return; end if;
  perform pg_advisory_xact_lock(hashtext(auth.uid()::text));
  delete from pin_failures f where f.at < now() - interval '5 minutes';
  if (select count(*) from pin_failures f where f.user_id = auth.uid()) >= 5 then
    error := 'Too many wrong PINs. Wait 5 minutes.'; return;
  end if;
  select p.name into name from people p where p.pin_hash = crypt(p_pin, p.pin_hash);
  if name is null then
    insert into pin_failures (user_id) values (auth.uid());
    error := 'PIN not recognised.';
  end if;
end $$;

-- Errors are returned rather than raised, so that wrong-PIN counts are kept.
create function public.identify_pin(p_pin text) returns json language sql security definer set search_path = public
as $$ select row_to_json(c) from check_pin(p_pin) c $$;

create function public.book_in(p_pin text, p_bay text, p_job text, p_po text) returns json
language plpgsql security definer set search_path = public as $$
declare who record;
begin
  select * into who from check_pin(p_pin);
  if who.error is not null then return row_to_json(who); end if;
  if coalesce(trim(p_job),'') = '' or coalesce(trim(p_po),'') = '' or not exists (select 1 from bays where code = p_bay) then
    return json_build_object('error','Check the bay, job number and PO number.');
  end if;
  insert into items (bay, bay_label, job, po, added_by) values (p_bay, p_bay, trim(p_job), trim(p_po), who.name);
  return json_build_object('name', who.name);
end $$;

create function public.take_out(p_pin text, p_ids uuid[]) returns json
language plpgsql security definer set search_path = public as $$
declare who record; n int;
begin
  select * into who from check_pin(p_pin);
  if who.error is not null then return row_to_json(who); end if;
  update items set removed_by = who.name, removed_at = now() where id = any(p_ids) and removed_at is null;
  get diagnostics n = row_count;
  return json_build_object('name', who.name, 'removed', n);
end $$;

-- Admin: add a person (p_id null) or change their PIN.
create function public.save_person(p_id uuid, p_name text, p_pin text) returns json
language plpgsql security definer set search_path = public, extensions as $$
begin
  if my_role() is distinct from 'admin' then return json_build_object('error','Admins only.'); end if;
  if p_pin !~ '^[0-9]{4}$' then return json_build_object('error','A PIN is four digits.'); end if;
  lock table people in share row exclusive mode;
  if exists (select 1 from people p where p.id is distinct from p_id and p.pin_hash = crypt(p_pin, p.pin_hash)) then
    return json_build_object('error','That PIN is taken. Choose another.');
  end if;
  if p_id is null then
    if coalesce(trim(p_name),'') = '' then return json_build_object('error','Enter a name.'); end if;
    if exists (select 1 from people p where lower(p.name) = lower(trim(p_name))) then
      return json_build_object('error','That name is already on the list.');
    end if;
    insert into people (name, pin_hash) values (trim(p_name), crypt(p_pin, gen_salt('bf', 8)));
  else
    update people set pin_hash = crypt(p_pin, gen_salt('bf', 8)) where id = p_id;
  end if;
  return json_build_object('ok', true);
end $$;

-- Access for signed-in users only. Nothing is open to the public.
revoke all on all tables in schema public from anon, authenticated;
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.bays to authenticated;
grant select (id, name), delete on public.people to authenticated;
grant select on public.items to authenticated;
grant select, update on public.settings to authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.my_role(), public.identify_pin(text), public.book_in(text,text,text,text),
  public.take_out(text,uuid[]), public.save_person(uuid,text,text) to authenticated;

-- Admins can rename people.
create policy people_edit on public.people for update to authenticated using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
grant update (name) on public.people to authenticated;

-- Allows bays named after engineers. Run once in the Supabase SQL Editor.
alter table public.bays add column if not exists label text check (length(trim(label)) between 1 and 40);
alter table public.bays drop constraint if exists bays_size_check;
alter table public.bays add constraint bays_size_check check (size in ('XS','S','M','L','XL','ENG'));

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
