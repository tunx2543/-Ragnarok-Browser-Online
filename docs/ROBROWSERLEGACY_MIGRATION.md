# roBrowserLegacy Client Migration

## Decision

The replacement client is roBrowserLegacy. The current Three.js client remains untouched until the new client passes the acceptance tests below. This branch is intentionally isolated from `main`.

## What the repository actually has today

- `client/src/grf-vfs.js`: custom local/remote GRF virtual filesystem and IndexedDB cache.
- `client/src/ro-asset-loader.js`, `ro-map-assets.js`, `ro-sprite-assets.js`: custom asset decoders and Three.js-oriented loading/rendering.
- `server/game-world.js`: a custom JSON/WebSocket simulation (not the rAthena map-server protocol).
- `server/rathena-db.js`: MySQL account/character database adapter; this is not a running rAthena login/char/map server.
- `server/index.js`: current HTTP API, static file host, and JSON WebSocket game gateway.
- Tigris GRF/BGM integrations and Supabase auth/profile APIs.

These pieces must not be represented as an already-working rAthena MMORPG connection.

## Target topology

1. Browser loads the roBrowserLegacy web client.
2. roBrowserLegacy loads game resources from a Remote Client HTTP endpoint. The upstream RemoteClient-JS currently expects GRF files plus DATA.INI in its resources directory (or mounted volume); it does not automatically read this project's Tigris bucket. Tigris-to-RemoteClient delivery therefore needs a tested S3-compatible mount/download adapter or a secure private staging volume.
3. Browser connects to a WebSocket-to-TCP proxy. The upstream unified RemoteClient-JS can also provide the static client and WebSocket proxy on one port, forwarding to rAthena login/char/map servers.
4. rAthena owns authoritative gameplay and its MySQL schema.
5. Supabase remains the website identity/profile/announcement layer. A trusted account-linking service maps a Supabase user to a real rAthena account; it must not invent or duplicate gameplay state.

## Compatibility gates (do these before switching production)

- Confirm the actual GRF archive format/encryption is supported by RemoteClient-JS. Its published documentation states support for GRF 0x200/0x300 without DES encryption; the existing custom GRF range reader is not automatically compatible with its API. Validate the user's actual archives before committing to this path.
- Confirm `data.grf` and `official_data.grf` precedence. Create a real DATA.INI / explicit GRF list for these exact object names; do not rename `official_data.grf` to `rdata.grf` without testing and do not assume alphabetical ordering.
- Confirm the Pre-Renewal client packet date (PACKETVER) against the exact rAthena build and client data. The date must be a deliberate, tested value, not inferred from the database.
- Disable packet obfuscation unless the selected client/proxy implementation explicitly supports it.
- Confirm the server advertises public, reachable login/char/map endpoints and the proxy permits only those configured destinations.
- Confirm CORS, HTTPS/WSS, cache headers, byte-range behavior, and browser memory usage on Android.
- Verify licensing and redistribution rules. Keep Gravity GRF files private; do not commit them or bake them into a public image.

## GRF preservation

Keep the existing Tigris buckets and object keys unchanged:
- `ro-game-assets/data.grf`
- `ro-game-assets/official_data.grf`
- `ragnarok-game-asset/BGM-SYSTEM.zip`

Do not download the multi-gigabyte archives into GitHub or the normal application build. Do not delete the existing GRF VFS, cache, archive endpoints, or BGM implementation during the first migration stage. They remain rollback/inspection paths until the Remote Client has passed real-file tests.

## Migration stages

### Stage A — isolated client foundation (this branch)
- Add the migration specification and official-format Config.local.js template.
- Add `scripts/build-robrowserlegacy.mjs`, which checks out upstream roBrowserLegacy at pinned commit `cc55f447eaca5f27c78e07778b3a02bb79801ec3`, installs the required browser-build dependencies (excluding the optional ESRGAN plugin), builds the Online + Thread + PWA client, and copies the result to `dist/robrowser/`.
- Add an isolated static route at `/robrowser/`; the existing root launcher and Three.js client remain the fallback.
- Build is explicit (`npm run build:robrowser`) and is not part of the production build command yet. GitHub Actions has passed the 56-test suite, the existing app build, and the upstream roBrowserLegacy client build. No production traffic switch.
- Add authenticated `GET /api/robrowser/grf-check`, which lists each expected Tigris object by exact prefix and reads only bytes 0–45 to check the GRF signature/version. It does not download the archives. The response deliberately reports encryption as `not_verified`.

### Stage B — resource proof
- Call `/api/robrowser/grf-check` with a valid Supabase access token to verify that both exact Tigris objects are present, range-readable, and have a GRF 0x200/0x300 header. This is only a 46-byte header check, not a full archive validation or proof that DES encryption is absent.
- Provide the upstream RemoteClient-JS with the actual GRF archives and DATA.INI through a private volume or verified S3-compatible integration. Do not expose Tigris credentials to the browser.
- Load actual Prontera map files, textures, sprites, ACT animations, and BGM from the user's archives.
- Record missing-resource requests and compare the rendered result against a known-good desktop client.
- Test mobile Chrome memory and load times.

### Stage C — real game connection
- Deploy/configure rAthena login, char, and map servers.
- Configure WebSocket proxy and PACKETVER.
- Test account login, character selection, map entry, movement, combat, inventory, and reconnect using rAthena packets.
- Keep the current JSON `/ws` game simulation separate; do not bridge its JSON messages into rAthena packets.

### Stage D — account and GM integration
- Implement secure Supabase-to-rAthena account linking.
- Provision/authorize GM accounts only server-side and mirror the intended GM level in rAthena.
- Keep Supabase announcements/friends/presence as web/community features unless a corresponding in-game packet/plugin is implemented.

### Stage E — production cutover
Only switch the default game route after all acceptance tests pass. Retain a rollback route to the previous client until production verification is complete.

## Client configuration template

The example in `client/robrowserlegacy/Config.local.js.example` is a template only. The isolated build script writes a safe starter `Config.local.js` with no server entries and no credentials. Values such as host, ports, PACKETVER, Remote Client URL, and WebSocket proxy URL must be filled from the actual rAthena and Remote Client deployment. Do not deploy placeholder endpoints.

## Acceptance checklist

- [ ] roBrowserLegacy client builds successfully and is served over HTTPS.
- [ ] `/api/robrowser/grf-check` reports both GRFs found, readable, and header-compatible (encryption still needs full validation).
- [ ] Remote Client can read the actual private Tigris GRFs without public exposure.
- [ ] Prontera and prt_fild08 render with original textures and geometry.
- [ ] Player and Poring sprites use matching SPR/ACT files and correct 8-way directions.
- [ ] BGM and at least one map sound effect load from the real resource set.
- [ ] PACKETVER and Pre-Renewal mode match rAthena.
- [ ] Login, character select, map entry, movement, combat, inventory, and reconnect work against rAthena.
- [ ] Android Chrome test passes without exhausting memory.
- [ ] Existing Supabase accounts and stored profile data remain intact.
- [ ] Production rollback is tested.

## Important limitation

This branch now includes an explicit, pinned build script for the upstream roBrowserLegacy browser client and an isolated `/robrowser/` static route after that build is run. It still does not contain the RemoteClient-JS runtime or a live GRF delivery path. The upstream RemoteClient-JS expects local GRF files in its resources directory and documents GRF 0x200/0x300 without DES encryption; direct Tigris bucket access is not established. A private GRF delivery path and reachable rAthena + WebSocket proxy are required. Render's current single Node service and existing MySQL adapter do not by themselves provide those components. Do not switch the live game to this client until the resource and network gates pass.
