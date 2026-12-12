#!/usr/bin/env bash
set -euo pipefail

sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  ca-certificates curl git make gcc g++ pkg-config \
  libmariadb-dev libmariadb-dev-compat libpcre3-dev zlib1g-dev libssl-dev

if [ ! -d /workspaces/rathena/.git ]; then
  git clone --depth 1 https://github.com/rathena/rathena.git /workspaces/rathena
fi

cd "$(git rev-parse --show-toplevel)"
npm install --no-audit --no-fund

echo
echo "Codespaces lab dependencies are ready."
echo "Next: read docs/RATHENA-CODESPACES-LAB.md and run the prepare command."
