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

## Local GRF and map asset inspection

The browser asset explorer reads the selected GRF files locally; the archive is not uploaded. Select data.grf and official_data.grf together in the file picker.

- GRF file table readers: Event Horizon 0x300 and classic 0x200.
- RSM/RSM2 model parser: reads classic RSM 1.4–1.9 and RSM2 2.2–2.3 headers, node hierarchy, mesh vertices, UVs, faces, texture references, and supported keyframe records. The explorer can show a diagnostic wireframe of original mesh geometry and link RSW model placements to matching GRF model files. This is not yet the final textured 3D renderer: hierarchical transforms, lighting/materials, texture sampling, and animation playback still need implementation and verification against the user's actual GRF files.
- IndexedDB local cache stores GRF file indexes and extracted individual assets (up to 16 MB per asset); cache keys include archive name, size, last-modified timestamp, and header bytes. Large indexes above 500,000 entries are not persisted to avoid excessive mobile storage use.
- The browser requests persistent storage where supported and displays estimated browser quota/usage. Browser storage may still be cleared by the user or the operating system; the original GRF must be selected again in a later session.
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
- rAthena MySQL values only in the server environment when the rAthena adapter is implemented.

For local development, run the API and Vite in separate terminals:
1. `npm run dev:api`
2. `npm run dev`

For production:
1. `npm install`
2. `npm test`
3. `npm run build`
4. `npm start`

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
