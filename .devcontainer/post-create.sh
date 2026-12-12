#!/usr/bin/env bash
set -euo pipefail

sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl git make gcc g++ pkg-config \
  libmariadb-dev libmariadb-dev-compat libpcre3-dev zlib1g-dev libssl-dev \
  mariadb-server mariadb-client

if [ ! -d /workspaces/rathena/.git ]; then
  git clone --depth 1 https://github.com/rathena/rathena.git /workspaces/rathena
fi

cd "$(git rev-parse --show-toplevel)"
npm install --no-audit --no-fund

echo
echo "Native rAthena lab dependencies are ready (no Docker required)."
echo "MariaDB: $(mariadb --version)"
echo "Next: bash scripts/codespaces-rathena-lab.sh prepare"
