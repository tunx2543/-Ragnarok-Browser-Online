# Supabase + rAthena data boundary

This project uses two databases by design.

## Supabase (PostgreSQL)
- Supabase Auth: website/player identity and sessions.
- `ro_player_profiles`: maps a Supabase user UUID to a rAthena account ID.
- `ro_announcements`: published website/game notices.
- `ro_friend_links`: social friend requests and accepted relationships.
- `ro_presence`: lightweight lobby/website presence only; not authoritative movement.

## rAthena (MySQL/MariaDB)
- Login credentials/account records used by rAthena.
- Character slots, stats, EXP, Zeny, inventory, storage, skills, guild/party gameplay state.
- Combat, NPC, monster, map and GM command authority.

Do not mirror authoritative character stats or inventory into Supabase. The game server remains authoritative. The backend must perform account linking and any privileged writes; browser clients never receive Supabase secret/service-role keys or MySQL credentials.

## Account linking
1. Player signs in with Supabase Auth.
2. Backend verifies the Supabase access token.
3. Backend resolves/creates the matching rAthena account using a server-side-only account-link flow.
4. Store the resulting integer account ID in `ro_player_profiles.rathena_account_id`.
5. The client connects to rAthena through the WebSocket proxy using the configured browser client protocol. Supabase is not a replacement for the Ragnarok login/character/map protocol.

Never derive GM permission from user-editable profile metadata. GM access is assigned server-side and enforced by rAthena/backend.

## Migration
The SQL in `supabase/migrations/20261209000100_ro_online_identity_social.sql` is intended only for a dedicated Ragnarok Supabase project. Do not apply it to the existing general or Cozy Farming Supabase projects. It enables RLS and grants read-only client access; writes remain backend-only.

New Supabase projects may require enabling the tables in Data API settings explicitly. Keep RLS enabled regardless.

## Required server environment
- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY` (server only; never VITE_ prefixed)
- `SUPABASE_PUBLISHABLE_KEY` (optional for browser SDK; safe to expose with RLS)
- rAthena MySQL connection variables belong only in the game-server environment.
