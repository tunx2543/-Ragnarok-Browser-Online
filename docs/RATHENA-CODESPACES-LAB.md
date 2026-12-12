# Temporary rAthena test lab with GitHub Codespaces

This is an **isolated test environment**, not a 24/7 production host. It does not change the Render production service or merge the roBrowser migration PR.

## Why this route

- rAthena itself is open source and can be compiled without a license fee.
- Render Free web services are not a suitable host for the full rAthena stack: they spin down when idle, have an ephemeral filesystem, and do not provide the persistent disks or separate always-on worker/private-service plans needed for a durable game server.
- GitHub Codespaces provides a temporary Linux environment with Docker support and public forwarding for the browser gateway. Personal GitHub Free accounts currently include 120 core-hours and 15 GB-month of storage; on a 2-core Codespace that is 60 hours of active runtime per month. It is therefore for testing, not continuous public play.

## Create the Codespace

1. Open this repository on GitHub and switch to branch `feature/codespaces-rathena-lab`.
2. Tap **Code → Codespaces → Create codespace on feature/codespaces-rathena-lab**.
3. Keep the default 2-core machine to conserve the included quota. Wait for the dev container setup to finish.
4. Open the Codespaces terminal.

The setup installs Node 22 and Docker-in-Docker, installs the rAthena build dependencies, clones the official rAthena source into `/workspaces/rathena`, and installs this browser project's Node dependencies.

## Build and start rAthena

From the Ragnarok Browser repository root, run:

```bash
bash scripts/codespaces-rathena-lab.sh prepare
```

This uses the official rAthena Docker development stack and compiles **Pre-Renewal, PACKETVER 20120410**. The official rAthena Docker guide describes this stack as a development environment, not a production deployment.

To check or restart it later:

```bash
bash scripts/codespaces-rathena-lab.sh status
bash scripts/codespaces-rathena-lab.sh start
```

## Start the browser gateway

The existing Node gateway proxies browser WebSockets to the local rAthena TCP ports. Keep the rAthena ports local; only the browser gateway port 3000 needs public forwarding.

From the repository root, build the web app and roBrowserLegacy client:

```bash
npm run build
npm run build:robrowser
```

Then start the gateway with the local rAthena host and local MariaDB connection:

```bash
RO_SERVER_HOST=127.0.0.1 \
RO_PUBLIC_HOST=127.0.0.1 \
RO_PACKETVER=20120410 \
RO_RENEWAL=false \
RATHENA_DB_HOST=127.0.0.1 \
RATHENA_DB_PORT=3306 \
RATHENA_DB_NAME=ragnarok \
RATHENA_DB_USER=ragnarok \
RATHENA_DB_PASSWORD=ragnarok \
PORT=3000 npm start
```

When Codespaces reports port 3000, open the **Ports** panel and change port 3000 visibility to **Public**. Do not make ports 3306, 6900, 6121, or 5121 public; the Node WebSocket gateway connects to the local rAthena ports.

Open the forwarded port's browser URL with `/robrowser/` appended.

## Supabase, Tigris, and database roles

- Supabase remains the account/auth and browser-game application data service.
- rAthena still requires its own MySQL/MariaDB-compatible database. Supabase's hosted Postgres is not a drop-in MySQL replacement for rAthena.
- The local MariaDB in this Codespace is only for this test. Do not treat it as durable production storage.
- The browser client still needs the existing Tigris credentials to read the user's GRF archives. Set required credentials as Codespaces secrets/environment variables; never commit them to Git or paste them into chat.

## Important limits

- Codespaces stops when its idle timeout is reached and consumes included compute while active. The included quota is limited; if it is exhausted and no payment method is configured, GitHub blocks further Codespaces use until the quota resets.
- A stopped or deleted Codespace is not a 24/7 game host. Do not promise players continuous availability.
- This setup is not yet verified against the user's actual GRF archives or a complete login → character → map session.
- Keep the Render production service and the existing draft migration PR unchanged until the acceptance checks pass.

References:
- [rAthena Docker development guide](https://rathena.github.io/user-guides/installing/docker/)
- [GitHub Codespaces included usage](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces)
- [GitHub Codespaces port forwarding](https://docs.github.com/en/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace)
