# Temporary native rAthena test lab with GitHub Codespaces

This is an **isolated test environment**, not a 24/7 production host. It does not change the Render production service or merge the roBrowser migration PR.

## Why this route

This lab compiles and runs rAthena directly inside the Codespaces Linux environment. It does **not** use Docker or Docker Compose. MariaDB runs locally for testing.

Codespaces is temporary and consumes included compute while active. It is for testing, not continuous public play.

## Setup

Open the Codespace on branch `feature/codespaces-rathena-lab`. If it was created before the native setup change, open its terminal and run:

```bash
git pull
bash .devcontainer/post-create.sh
```

The setup installs native compiler dependencies and MariaDB, clones the official rAthena source into `/workspaces/rathena`, and installs this browser project's Node dependencies. No Docker installation or daemon is required.

## Build rAthena

From the Ragnarok Browser repository root, run:

```bash
bash scripts/codespaces-rathena-lab.sh prepare
```

This compiles **Pre-Renewal, PACKETVER 20120410** and starts the local MariaDB service. The script creates the local `ragnarok` database and test account. Import the rAthena SQL schema before starting login/char/map servers.

Check status:

```bash
bash scripts/codespaces-rathena-lab.sh status
```

After the database schema and rAthena configuration are ready, start the server processes:

```bash
bash scripts/codespaces-rathena-lab.sh start
```

Stop the server processes:

```bash
bash scripts/codespaces-rathena-lab.sh stop
```

## Browser gateway

The existing Node gateway proxies browser WebSockets to local rAthena TCP ports. Build the web app and roBrowserLegacy client:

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

When Codespaces reports port 3000, set its visibility to **Public**. Do not make ports 3306, 6900, 6121, or 5121 public. Open the forwarded port URL with `/robrowser/` appended.

## Data roles and limits

- Supabase remains the account/auth and browser-game application data service.
- rAthena requires its own MySQL/MariaDB-compatible database. Supabase hosted Postgres is not a drop-in replacement.
- Local MariaDB data and server processes in Codespaces are temporary test data, not durable production hosting.
- The browser client still needs the existing Tigris credentials to read the GRF archives. Keep credentials in Codespaces secrets/environment variables; never commit them to Git or paste them into chat.
- This setup is not yet verified against the user's actual GRF archives or a complete login → character → map session.
- Keep the Render production service and the existing draft migration PR unchanged until acceptance checks pass.
