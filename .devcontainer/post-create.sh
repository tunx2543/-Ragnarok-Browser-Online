#!/usr/bin/env bash
set -euo pipefail

sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl git make gcc g++ pkg-config \
  libmariadb-dev libmariadb-dev-compat libpcre3-dev zlib1g-dev libssl-dev \
  docker.io docker-compose-v2

# Start the Docker daemon explicitly as a fallback in Codespaces.
if ! docker info >/dev/null 2>&1; then
  sudo service docker start
fi

if ! docker info >/dev/null 2>&1; then
  echo "Docker daemon did not start. Check the Codespaces creation log." >&2
  exit 1
fi

if [ ! -d /workspaces/rathena/.git ]; then
  git clone --depth 1 https://github.com/rathena/rathena.git /workspaces/rathena
fi

cd "$(git rev-parse --show-toplevel)"
npm install --no-audit --no-fund

echo
echo "Codespaces lab dependencies are ready."
echo "Docker:"
docker --version
docker compose version
echo "Next: run bash scripts/codespaces-rathena-lab.sh prepare"
