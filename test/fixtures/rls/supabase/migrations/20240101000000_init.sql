-- initial schema: profiles is created and never protected
create table if not exists public.profiles (
  id uuid primary key,
  email text
);

create table public.orders (
  id uuid primary key,
  total integer
);

alter table public.orders enable row level security;
alter table public.orders disable row level security;

create table public.notes (id uuid primary key);
alter table public.notes enable row level security;

create table public.legacy (id uuid primary key);
drop table public.legacy;