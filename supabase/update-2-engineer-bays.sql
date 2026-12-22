-- Allows bays named after engineers. Run once in the Supabase SQL Editor.
alter table public.bays add column if not exists label text check (length(trim(label)) between 1 and 40);
alter table public.bays drop constraint if exists bays_size_check;
alter table public.bays add constraint bays_size_check check (size in ('XS','S','M','L','XL','ENG'));
