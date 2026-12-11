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
2. roBrowserLegacy loads game resources from a Remote Client HTTP endpoint. The Remote Client must read the private GRF archives from Tigris (or a mounted private volume) and expose the resource URLs expected by roBrowserLegacy.
3. Browser connects to a WebSocket-to-TCP proxy. The proxy forwards to rAthena login/char/map servers.
4. rAthena owns authoritative gameplay and its MySQL schema.
5. Supabase remains the website identity/profile/announcement layer. A trusted account-linking service maps a Supabase user to a real rAthena account; it must not invent or duplicate gameplay state.

## Compatibility gates (do these before switching production)

- Confirm the actual GRF archive format/encryption is supported by the selected Remote Client. The existing custom GRF range reader is not automatically compatible with roBrowserLegacy's Remote Client API.
- Confirm `data.grf` and `official_data.grf` precedence. Use a real DATA.INI / explicit GRF list; do not assume alphabetical ordering.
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

### Stage A — isolated client shell (this branch)
- Add roBrowserLegacy in a separate build/output path.
- Add a dedicated client config template; never put secrets in browser config.
- Keep the current launcher and Three.js client available as fallback.
- No production traffic switch.

### Stage B — resource proof
- Point Remote Client at the private GRF store.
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

The example in `client/robrowserlegacy/Config.local.js.example` is a template only. Values such as host, ports, PACKETVER, Remote Client URL, and WebSocket proxy URL must be filled from the actual rAthena and Remote Client deployment. Do not deploy placeholder endpoints.

## Acceptance checklist

- [ ] roBrowserLegacy client builds successfully and is served over HTTPS.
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

This stage does not claim that the new client is already connected or playable. A Remote Client backed by Tigris and a reachable rAthena + WebSocket proxy are required. Render's current single Node service and existing MySQL adapter do not by themselves provide those components.
