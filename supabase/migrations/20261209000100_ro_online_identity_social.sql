-- Ragnarok Browser Online: Supabase identity/social layer
-- Apply ONLY to a dedicated Ragnarok Supabase project.
-- rAthena gameplay data remains in its own MySQL/MariaDB database.

create table if not exists public.ro_player_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  rathena_account_id integer unique,
  display_name text not null check (char_length(display_name) between 1 and 24),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ro_announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  body text not null check (char_length(body) between 1 and 5000),
  created_by uuid references auth.users(id) on delete set null,
  published boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.ro_friend_links (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users(id) on delete cascade,
  addressee_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'blocked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ro_friend_links_not_self check (requester_id <> addressee_id),
  constraint ro_friend_links_unique_pair unique (requester_id, addressee_id)
);

create table if not exists public.ro_presence (
  user_id uuid primary key references auth.users(id) on delete cascade,
  character_name text,
  map_name text,
  presence_state text not null default 'offline'
    check (presence_state in ('online', 'offline', 'selecting_character')),
  last_seen_at timestamptz not null default now()
);

create index if not exists ro_friend_links_addressee_status_idx
  on public.ro_friend_links (addressee_id, status);
create index if not exists ro_friend_links_requester_status_idx
  on public.ro_friend_links (requester_id, status);
create index if not exists ro_announcements_published_at_idx
  on public.ro_announcements (published_at desc)
  where published = true;

alter table public.ro_player_profiles enable row level security;
alter table public.ro_announcements enable row level security;
alter table public.ro_friend_links enable row level security;
alter table public.ro_presence enable row level security;

-- Players may read only their own account mapping. Writes are backend-only.
create policy "ro_profiles_select_own"
  on public.ro_player_profiles for select to authenticated
  using ((select auth.uid()) = user_id);

-- Published notices are readable by signed-in players; publishing is backend/GM-only.
create policy "ro_announcements_read_published"
  on public.ro_announcements for select to authenticated
  using (published = true);

-- Friend lists are visible only to either participant. Mutations go through backend.
create policy "ro_friend_links_read_participant"
  on public.ro_friend_links for select to authenticated
  using ((select auth.uid()) = requester_id or (select auth.uid()) = addressee_id);

-- Presence is read-only to clients; backend updates heartbeat and map state.
create policy "ro_presence_read_authenticated"
  on public.ro_presence for select to authenticated
  using (true);

grant select on public.ro_player_profiles to authenticated;
grant select on public.ro_announcements to authenticated;
grant select on public.ro_friend_links to authenticated;
grant select on public.ro_presence to authenticated;

-- No INSERT/UPDATE/DELETE grants are given to anon/authenticated.
-- Backend uses a server-side Supabase secret key and validates the caller.
