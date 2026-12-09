-- Run this once: Supabase dashboard > SQL Editor > New query > paste > Run

-- ========== TABLES ==========
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  role text not null check (role in ('reader','writer')),
  created_at timestamptz default now()
);
create unique index profiles_username_key on public.profiles (lower(username));

create table public.books (
  id text primary key,
  writer_id uuid not null references public.profiles(id) on delete cascade,
  writer text not null,
  title text not null default '',
  author text default '',
  genre text default '',
  synopsis text default '',
  status text default 'Ongoing',
  cover text default '',
  chapters jsonb not null default '[]',
  created_at timestamptz default now()
);

create table public.ratings (
  book_id text not null references public.books(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  username text not null,
  rating int not null check (rating between 1 and 5),
  primary key (book_id, user_id)
);

create table public.bookmarks (
  user_id uuid not null references public.profiles(id) on delete cascade,
  book_id text not null references public.books(id) on delete cascade,
  primary key (user_id, book_id)
);

-- ========== AUTO-CREATE PROFILE WHEN SOMEONE REGISTERS ==========
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, role)
  values (
    new.id,
    new.raw_user_meta_data->>'username',
    case when new.raw_user_meta_data->>'role' = 'writer' then 'writer' else 'reader' end
  );
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ========== SECURITY (Row Level Security) ==========
alter table public.profiles  enable row level security;
alter table public.books     enable row level security;
alter table public.ratings   enable row level security;
alter table public.bookmarks enable row level security;

-- profiles: anyone can look up usernames (needed to check duplicates); nobody can edit them
create policy "profiles readable" on public.profiles for select using (true);

-- books: everyone reads, only the owner writes
create policy "books readable" on public.books for select using (true);
create policy "writers insert own books" on public.books for insert
  with check (auth.uid() = writer_id);
create policy "writers update own books" on public.books for update
  using (auth.uid() = writer_id) with check (auth.uid() = writer_id);
create policy "writers delete own books" on public.books for delete
  using (auth.uid() = writer_id);

-- ratings: everyone reads, you only change your own
create policy "ratings readable" on public.ratings for select using (true);
create policy "rate as yourself" on public.ratings for insert
  with check (auth.uid() = user_id);
create policy "change own rating" on public.ratings for update
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- bookmarks: private to each user
create policy "own bookmarks read" on public.bookmarks for select using (auth.uid() = user_id);
create policy "own bookmarks add" on public.bookmarks for insert with check (auth.uid() = user_id);
create policy "own bookmarks remove" on public.bookmarks for delete using (auth.uid() = user_id);
