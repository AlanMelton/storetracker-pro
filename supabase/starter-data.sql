-- Optional example bays. Delete or edit them later in Setup.
insert into public.bays (code, size, rack)
select 'XS-0'||n, 'XS', 'Rack A' from generate_series(1,4) n union all
select 'S-0'||n,  'S',  'Rack A' from generate_series(1,3) n union all
select 'M-0'||n,  'M',  'Rack B' from generate_series(1,3) n union all
select 'L-0'||n,  'L',  'Rack C' from generate_series(1,2) n union all
select 'XL-0'||n, 'XL', 'Floor'  from generate_series(1,2) n;
