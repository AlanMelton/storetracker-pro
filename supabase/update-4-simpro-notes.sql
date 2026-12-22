-- Update 4: add a job note in SimPro when equipment is booked into a bay.
-- Safe to run before you have a key: nothing is sent until a Vault secret
-- called simpro_api_key exists. Run once, in the Supabase SQL Editor.
create extension if not exists pg_net;

create table public.simpro_config (
  id int primary key check (id = 1),
  base_url text not null,
  company_id int not null default 0
);
insert into public.simpro_config values (1, 'https://solidstatesecurity.simprosuite.com', 0);

create table public.simpro_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  job text,
  note text,
  request_id bigint,
  problem text
);
alter table public.simpro_config enable row level security;
alter table public.simpro_log enable row level security;

create function public.simpro_key() returns text language sql stable security definer set search_path = public
as $$ select trim(decrypted_secret) from vault.decrypted_secrets where name = 'simpro_api_key' $$;

create function public.simpro_note() returns trigger
language plpgsql security definer set search_path = public as $$
declare key text; cfg simpro_config; job_no text; bay_name text; msg text; req bigint; po_text text;
begin
  if new.moved_from is not null then return new; end if;  -- transfers are not noted
  key := simpro_key();
  if coalesce(key,'') = '' then return new; end if;
  select * into cfg from simpro_config where id = 1;
  -- accepts 12345, Job 12345 or #12345; anything else is logged, not guessed
  job_no := substring(new.job from '(?i)^\s*(?:job)?[\s#:-]*([0-9]{1,9})\s*$');
  if job_no is null then
    insert into simpro_log (job, problem) values (new.job, 'Not a job number, so no note was sent');
    return new;
  end if;
  select coalesce(nullif(label,''), code) into bay_name from bays where code = new.bay;
  -- add "PO" in front unless it was already typed
  po_text := regexp_replace(new.po, '(?i)^\s*p\.?o\.?(?=[\s#:0-9-])[\s#:-]*', '');
  if po_text !~* '^po' then po_text := 'PO ' || po_text; end if;
  msg := format('%s - Job %s allocated to %s by %s on %s',
    po_text,
    job_no, coalesce(bay_name, new.bay), new.added_by,
    to_char(new.added_at at time zone 'Europe/London', 'DD/MM/YYYY, HH24:MI'));
  req := net.http_post(
    url := format('%s/api/v1.0/companies/%s/jobs/%s/notes/', cfg.base_url, cfg.company_id, job_no),
    body := jsonb_build_object('Subject', 'Stores allocation', 'Note', msg),
    headers := jsonb_build_object('Authorization', 'Bearer ' || key, 'Content-Type', 'application/json'),
    timeout_milliseconds := 10000);
  insert into simpro_log (job, note, request_id) values (job_no, msg, req);
  return new;
exception when others then
  -- a SimPro problem must never stop a booking
  begin insert into simpro_log (job, problem) values (new.job, sqlerrm); exception when others then null; end;
  return new;
end $$;

create trigger items_simpro_note after insert on public.items
  for each row execute function public.simpro_note();

-- For checking the connection from the SQL Editor:
--   select simpro_check();   then, a few seconds later:
--   select status_code, content, error_msg from net._http_response order by id desc limit 1;
create function public.simpro_check() returns bigint language sql security definer set search_path = public
as $$
  select net.http_get(url := base_url || '/api/v1.0/companies/',
    headers := jsonb_build_object('Authorization', 'Bearer ' || simpro_key()))
  from simpro_config where id = 1
$$;

revoke execute on function public.simpro_key() from public, anon, authenticated;
revoke execute on function public.simpro_note() from public, anon, authenticated;
revoke execute on function public.simpro_check() from public, anon, authenticated;
revoke all on public.simpro_config, public.simpro_log from anon, authenticated;
