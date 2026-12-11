-- Player social directory and self-service RLS policies.
-- Exposes only public display names; private rAthena account mapping stays owner-only.

create table if not exists public.ro_player_directory (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 24),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists ro_player_directory_display_name_lower_uidx
  on public.ro_player_directory (lower(display_name));

alter table public.ro_player_directory enable row level security;

create policy "ro_player_directory_read_authenticated"
  on public.ro_player_directory for select to authenticated
  using (true);

create policy "ro_player_directory_insert_own"
  on public.ro_player_directory for insert to authenticated
  with check ((select auth.uid()) = user_id);

revoke insert, update, delete on public.ro_player_directory from authenticated;
grant select on public.ro_player_directory to authenticated;
grant insert (user_id, display_name) on public.ro_player_directory to authenticated;

revoke insert, update, delete on public.ro_player_profiles from authenticated;
grant insert (user_id, display_name) on public.ro_player_profiles to authenticated;

create policy "ro_profiles_insert_own"
  on public.ro_player_profiles for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "ro_friend_links_insert_requester"
  on public.ro_friend_links for insert to authenticated
  with check ((select auth.uid()) = requester_id);

create policy "ro_friend_links_accept_pending"
  on public.ro_friend_links for update to authenticated
  using ((select auth.uid()) = addressee_id and status = 'pending')
  with check ((select auth.uid()) = addressee_id and status = 'accepted');

revoke insert on public.ro_friend_links from authenticated;
grant insert (requester_id, addressee_id) on public.ro_friend_links to authenticated;
revoke update on public.ro_friend_links from authenticated;
grant update (status, updated_at) on public.ro_friend_links to authenticated;

create policy "ro_friend_links_delete_participant"
  on public.ro_friend_links for delete to authenticated
  using ((select auth.uid()) = requester_id or (select auth.uid()) = addressee_id);

grant delete on public.ro_friend_links to authenticated;

create policy "ro_presence_insert_own"
  on public.ro_presence for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "ro_presence_update_own"
  on public.ro_presence for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant insert, update on public.ro_presence to authenticated;
