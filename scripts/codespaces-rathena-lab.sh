#!/usr/bin/env bash
set -euo pipefail

RATHENA_DIR="${RATHENA_DIR:-/workspaces/rathena}"
PID_DIR="${RATHENA_DIR}/.codespaces-pids"
LOG_DIR="${RATHENA_DIR}/.codespaces-logs"

usage() {
  cat <<'EOF'
Usage:
  bash scripts/codespaces-rathena-lab.sh prepare
  bash scripts/codespaces-rathena-lab.sh start
  bash scripts/codespaces-rathena-lab.sh status
  bash scripts/codespaces-rathena-lab.sh stop

This lab runs rAthena natively on Codespaces. Docker is not used.
prepare: start MariaDB and compile Pre-Renewal (PACKETVER 20120410).
start:   start the compiled login/char/map server processes.
status:  show MariaDB and rAthena process status.
stop:    stop only the rAthena processes started by this script.
EOF
}

if [ ! -d "$RATHENA_DIR/.git" ]; then
  echo "rAthena source not found at $RATHENA_DIR" >&2
  echo "The Codespaces setup must finish cloning /workspaces/rathena first." >&2
  exit 1
fi

mkdir -p "$PID_DIR" "$LOG_DIR"

start_database() {
  if ! sudo service mariadb status >/dev/null 2>&1; then
    sudo service mariadb start
  fi
  mariadb -uroot -e "CREATE DATABASE IF NOT EXISTS ragnarok;"
  mariadb -uroot -e "CREATE USER IF NOT EXISTS 'ragnarok'@'127.0.0.1' IDENTIFIED BY 'ragnarok';"
  mariadb -uroot -e "CREATE USER IF NOT EXISTS 'ragnarok'@'localhost' IDENTIFIED BY 'ragnarok';"
  mariadb -uroot -e "GRANT ALL PRIVILEGES ON ragnarok.* TO 'ragnarok'@'127.0.0.1'; GRANT ALL PRIVILEGES ON ragnarok.* TO 'ragnarok'@'localhost'; FLUSH PRIVILEGES;"
}

start_one() {
  local name="$1"
  local binary="$2"
  if [ ! -x "$RATHENA_DIR/$binary" ]; then
    echo "Missing compiled server: $RATHENA_DIR/$binary. Run prepare first." >&2
    return 1
  fi
  if [ -f "$PID_DIR/$name.pid" ] && kill -0 "$(cat "$PID_DIR/$name.pid")" 2>/dev/null; then
    echo "$name already running (PID $(cat "$PID_DIR/$name.pid"))."
    return
  fi
  (cd "$RATHENA_DIR" && nohup "./$binary" >"$LOG_DIR/$name.log" 2>&1 & echo $! >"$PID_DIR/$name.pid")
  sleep 1
  if kill -0 "$(cat "$PID_DIR/$name.pid")" 2>/dev/null; then
    echo "$name started (PID $(cat "$PID_DIR/$name.pid"))."
  else
    echo "$name failed to start. Recent log:"
    tail -30 "$LOG_DIR/$name.log" || true
    return 1
  fi
}

case "${1:-}" in
  prepare)
    start_database
    cd "$RATHENA_DIR"
    ./configure --enable-prere --enable-packetver=20120410
    make clean
    make server -j2
    echo
    echo "Build finished. Server binaries:"
    ls -lh login-server char-server map-server
    echo
    echo "MariaDB database 'ragnarok' is ready. If this is a fresh database, import rAthena SQL files before starting the servers."
    ;;
  start)
    start_database
    start_one login-server login-server
    start_one char-server char-server
    start_one map-server map-server
    ;;
  status)
    echo "MariaDB:"
    sudo service mariadb status || true
    echo
    echo "rAthena processes:"
    for name in login-server char-server map-server; do
      if [ -f "$PID_DIR/$name.pid" ] && kill -0 "$(cat "$PID_DIR/$name.pid")" 2>/dev/null; then
        echo "$name running (PID $(cat "$PID_DIR/$name.pid"))"
      else
        echo "$name not running"
        [ ! -f "$LOG_DIR/$name.log" ] || tail -8 "$LOG_DIR/$name.log"
      fi
    done
    ;;
  stop)
    for name in map-server char-server login-server; do
      if [ -f "$PID_DIR/$name.pid" ]; then
        pid="$(cat "$PID_DIR/$name.pid")"
        kill "$pid" 2>/dev/null || true
        rm -f "$PID_DIR/$name.pid"
        echo "Stopped $name (PID $pid)."
      fi
    done
    ;;
  *)
    usage
    exit 2
    ;;
esac
