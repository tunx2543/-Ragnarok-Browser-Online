# Game server integration

Target: **rAthena**, configured for **Pre-Renewal** by default.

The browser client cannot connect directly to a traditional Ragnarok TCP game socket. A WebSocket gateway/proxy is required to translate browser WebSocket traffic to the server's TCP protocol.

## Required services

1. rAthena login, character, and map servers.
2. WebSocket proxy compatible with the selected browser client and rAthena packet version.
3. Asset delivery endpoint for authorized client resources.
4. HTTPS deployment and secure configuration for public access.

Do not expose database credentials or GM credentials in browser code. GM authorization must be enforced by the server.

This repository does not yet include a configured rAthena server or a working WebSocket proxy.
