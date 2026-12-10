# Ragnarok Browser Online

Browser-first classic Ragnarok Online project targeting **Pre-Renewal**. The repository is currently an integration foundation, not yet a playable Ragnarok client/server.

## Current implementation

- Supabase project provisioned: `aipulprfmjeobullipwo` (Singapore).
- Database migration applied: player profile mapping, GM announcements, friend links, and lobby presence.
- Email/password sign-up and sign-in UI using the pinned `@supabase/supabase-js` client.
- Node HTTP API verifies access tokens against Supabase Auth and serves profile, published announcements, friend links, and linked-player presence.
- Supabase secret key is server-only. The browser receives only the publishable key.
- Tigris (`ro-game-assets`) is integrated as private object storage for shared assets and remote GRF archives. Existing Supabase Storage objects remain readable as a backward-compatible fallback.
- Remote GRF archives under `archives/` are indexed through authenticated HTTP byte-range requests; the browser fetches the GRF table and individual requested entries, not the entire multi-gigabyte archive.
- rAthena account/character gameplay data remains intended for MySQL/MariaDB, not Supabase.
- Added a server-only MySQL adapter with read-only database health and linked-account lookup endpoints.

## Local GRF and map asset inspection

The browser asset explorer can read selected local GRFs or private remote GRFs stored in Tigris. Upload GRF/GPF objects under `archives/` (for example `archives/data.grf`). The server exposes authenticated byte-range reads, so the full archive is not downloaded. Local GRFs remain supported.

- GRF file table readers: Event Horizon 0x300 and classic 0x200.
- RSM/RSM2 model parser: reads classic RSM 1.4–1.9 and RSM2 2.2–2.3 headers, node hierarchy, mesh vertices, UVs, faces, texture references, and supported keyframe records. The explorer can show a diagnostic wireframe of original mesh geometry and link RSW model placements to matching GRF model files. This is not yet the final textured 3D renderer: hierarchical transforms, lighting/materials, texture sampling, and animation playback still need implementation and verification against the user's actual GRF files.
- IndexedDB local cache stores GRF file indexes and extracted individual assets (up to 16 MB per asset); cache keys include archive name, size, last-modified timestamp, and header bytes. Large indexes above 500,000 entries are not persisted to avoid excessive mobile storage use.
- The browser requests persistent storage where supported and displays estimated browser quota/usage. Remote Tigris GRFs can be remounted from the private archive bucket on the next login.
- SPR previews: indexed/RLE and RGBA sprite data; ACT previews pair an ACT file with a same-path SPR.
- GAT navigation preview: versions 1.2 and 1.3, with walkable, blocked, cliff, and water tile classification.
- GND inspection: versions 1.7–1.9, ground cube heights, surface IDs, UV coordinates, vertex colors, texture paths, and lightmap references. The browser can match diffuse textures from the same GRF, decode TGA (including RLE) or browser-supported image formats, and render a textured top-down terrain preview.
- RSW scene inspection: versions 1.9 and 2.1, including model placements, dynamic lights, audio sources, and particle emitters.
- A combined map action on a GAT entry pairs same-basename GND and RSW files from the same selected GRF.

Important limitations:
- Legacy GRF entry encryption flags (MIXCRYPT and DES) use the fixed permutation decoder documented by libgrf/fstool and used by rAthena before zlib extraction. Newer client-specific Gravity encryption/GSF keys and LZMA-compressed entries are not yet supported. The legacy cipher is covered by synthetic block-schedule regression tests; extraction from the user's actual GRF is still unverified.
- The GND preview is a top-down 2D approximation using original diffuse textures and UVs when the matching files are present. Lightmaps, wall geometry, perspective, and full 3D scene rendering are not yet implemented.
- RSW 2.2+ build-header variants are reported as unsupported by the current scene-object decoder.
- These tools inspect original assets; they do not yet create a playable game scene or connect the client to rAthena.

Run the parser regression tests with `npm test`. The GitHub Actions workflow runs parser and GRF-crypto regression tests before `npm run build`. These synthetic tests do not replace verification against entries extracted from the user's actual GRF archives.

## Configure

Copy `.env.example` to `.env` and fill in:
- `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`: public browser configuration.
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`: backend configuration. The secret key must never be committed or exposed to the browser.
- `TIGRIS_ENDPOINT=https://t3.storage.dev`, `TIGRIS_BUCKET=ro-game-assets`, `TIGRIS_REGION=auto`, `TIGRIS_ACCESS_KEY_ID`, `TIGRIS_SECRET_ACCESS_KEY`: server-only Tigris credentials. AWS-compatible aliases are also accepted.
- rAthena MySQL values only in the server environment when the rAthena adapter is implemented.

For local development, run the API and Vite in separate terminals:
1. `npm run dev:api`
2. `npm run dev`

For production:
1. `npm install`
2. `npm test`
3. `npm run build`
4. `npm start`

The production server serves `dist/` and the `/api/*` routes on the configured `PORT`. Tigris routes support authenticated object listing, metadata, byte-range reads, small asset uploads, and signed single-PUT upload URLs for archives up to 5 GiB.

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


## Tigris remote archive layout

- Keep the `ro-game-assets` bucket private.
- Upload original client archives to `archives/data.grf`, `archives/official_data.grf`, or `archives/<patch-name>.gpf`.
- After a player signs in, the client lists `archives/`, reads each archive's GRF table through byte ranges, and extracts only requested entries.
- Individual imported assets are written under `tigris/assets/`; old `assets/` objects in the Supabase `ro-assets` bucket remain readable.
- Render must have `TIGRIS_ACCESS_KEY_ID`, `TIGRIS_SECRET_ACCESS_KEY`, `TIGRIS_ENDPOINT`, `TIGRIS_REGION`, and `TIGRIS_BUCKET` set (or AWS-compatible aliases). Never put secret keys in Vite variables or browser code.
- Signed single PUT supports up to 5 GiB. Files larger than 5 GiB need Multipart Upload, which is not implemented yet.
