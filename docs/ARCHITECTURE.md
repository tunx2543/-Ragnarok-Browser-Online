# Architecture

## Intended connection flow

Browser (mobile/desktop)
  -> HTTPS web application
  -> roBrowserLegacy-compatible client
  -> WebSocket proxy
  -> rAthena login / character / map services

The game server remains authoritative for account state, character state, inventory, combat, movement validation, and GM permissions.

## Version target

- Default mode: Pre-Renewal.
- Renewal: separate configuration profile in a later milestone.
- Packet version and client data must match the selected server/client configuration.

## Milestones

1. Browser shell and responsive controls.
2. Integrate the browser client and validate asset loading.
3. Configure rAthena and database.
4. Configure the WebSocket proxy and packet compatibility.
5. Test login, character creation, map entry, movement, combat, and GM commands.
