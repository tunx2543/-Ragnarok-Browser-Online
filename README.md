# Ragnarok Browser Online

Browser-first classic Ragnarok Online project targeting **Pre-Renewal**. The repository is currently an integration foundation, not yet a playable Ragnarok client/server.

## Current implementation

- Supabase project provisioned: `aipulprfmjeobullipwo` (Singapore).
- Database migration applied: player profile mapping, GM announcements, friend links, and lobby presence.
- Email/password sign-up and sign-in UI using the pinned `@supabase/supabase-js` client.
- Node HTTP API verifies access tokens against Supabase Auth and serves profile, published announcements, friend links, and linked-player presence.
- Supabase secret key is server-only. The browser receives only the publishable key.
- rAthena account/character gameplay data remains intended for MySQL/MariaDB, not Supabase.
- Added a server-only MySQL adapter with read-only database health and linked-account lookup endpoints.

## Configure

Copy `.env.example` to `.env` and fill in:
- `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`: public browser configuration.
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`: backend configuration. The secret key must never be committed or exposed to the browser.
- rAthena MySQL values only in the server environment when the rAthena adapter is implemented.

For local development, run the API and Vite in separate terminals:
1. `npm run dev:api`
2. `npm run dev`

For production:
1. `npm install`
2. `npm run build`
3. `npm start`

The production server serves `dist/` and the `/api/*` routes on the configured `PORT`.

## Supabase Auth setup

In Supabase Dashboard → Authentication → URL Configuration, add the deployed site URL and local development URL to the allowed redirect URLs. Email confirmation may be enabled; if enabled, players must confirm their email before a session is issued.

## Not implemented yet (do not treat as working)

- rAthena account provisioning and secure account-link workflow (the current MySQL adapter is read-only).
- rAthena login/char/map server configuration.
- WebSocket-to-TCP proxy and packet-version compatibility.
- roBrowserLegacy client integration.
- Real GRF-derived sprites, maps, effects, and item assets.
- GM role assignment and enforcement in rAthena.

The API deliberately does not create rAthena accounts or grant GM permissions. These require the actual rAthena schema, server configuration, and a trusted server-side authorization design.
