#!/usr/bin/env bash
set -euo pipefail

RATHENA_DIR="${RATHENA_DIR:-/workspaces/rathena}"
DOCKER_DIR="$RATHENA_DIR/tools/docker"

usage() {
  cat <<'EOF'
Usage:
  bash scripts/codespaces-rathena-lab.sh prepare
  bash scripts/codespaces-rathena-lab.sh start
  bash scripts/codespaces-rathena-lab.sh status
  bash scripts/codespaces-rathena-lab.sh stop

prepare: start the official rAthena Docker development stack, compile Pre-Renewal
         with PACKETVER 20120410, then start login/char/map services.
start:   start the already-prepared rAthena stack.
status:  show Docker Compose service status.
stop:    stop the rAthena stack (keeps its named database volume).
EOF
}

if [ ! -d "$DOCKER_DIR" ]; then
  echo "rAthena Docker folder not found at $DOCKER_DIR" >&2
  echo "Run this from the Ragnarok Browser repository inside the configured Codespace." >&2
  exit 1
fi

cd "$DOCKER_DIR"

case "${1:-}" in
  prepare)
    docker compose up -d
    docker compose run --rm builder bash -lc './configure --enable-prere --enable-packetver=20120410 && make clean server'
    docker compose up -d
    docker compose ps
    ;;
  start)
    docker compose up -d
    docker compose ps
    ;;
  status)
    docker compose ps
    ;;
  stop)
    docker compose down
    ;;
  *)
    usage
    exit 2
    ;;
esac
