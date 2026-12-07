-- re-enable orders, and re-create a scratch table without RLS
alter table only public.orders enable row level security;

drop table if exists public.temp_events;
create table public.temp_events (id uuid primary key);