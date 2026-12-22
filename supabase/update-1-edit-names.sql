-- Lets admins rename people. Run once in the Supabase SQL Editor.
create policy people_edit on public.people for update to authenticated using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
grant update (name) on public.people to authenticated;
