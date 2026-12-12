import net from "node:net";
import { WebSocketServer, WebSocket } from "ws";

const ALLOWED_GAME_PORTS = new Set([6900, 6121, 5121]);
const MAX_PENDING_BYTES = 256 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;

export function parseRathenaProxyPath(pathname) {
  const match = /^\/ws\/[^/:]+:(\d+)\/?$/.exec(String(pathname || ""));
  if (!match) return null;
  const port = Number(match[1]);
  return ALLOWED_GAME_PORTS.has(port) ? port : null;
}

export function attachRathenaWebSocketProxy(httpServer, {
  targetHost = process.env.RO_SERVER_HOST || process.env.RATHENA_HOST || "",
  allowedOrigins = (process.env.RATHENA_PROXY_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean)
} = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  const allowedPorts = configuredGamePorts();

  httpServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (!url.pathname.startsWith("/ws/")) return;
    const port = parseRathenaProxyPath(url.pathname, allowedPorts);
    if (!port) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const origin = req.headers.origin || "";
    const requestHost = String(req.headers.host || "").toLowerCase();
    let originHost = "";
    try { originHost = new URL(origin).host.toLowerCase(); } catch {}
    const originAllowed = origin && (originHost === requestHost || allowedOrigins.includes(origin));
    if (!originAllowed) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!targetHost || !/^[a-zA-Z0-9.-]+$/.test(targetHost)) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
      const tcp = net.createConnection({ host: targetHost, port });
      let connected = false;
      let pendingBytes = 0;
      const pending = [];
      tcp.setTimeout(CONNECT_TIMEOUT_MS);

      tcp.once("connect", () => {
        connected = true;
        tcp.setTimeout(0);
        for (const message of pending) tcp.write(message);
        pending.length = 0;
        pendingBytes = 0;
      });
      tcp.on("data", data => {
        if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: true });
      });
      tcp.on("timeout", () => tcp.destroy(new Error("rAthena TCP connection timed out")));
      tcp.on("error", error => {
        console.warn("[roBrowser wsProxy] TCP connection failed:", error.message);
        if (ws.readyState === WebSocket.OPEN) ws.close(1011, "Game server unavailable");
      });
      tcp.on("close", () => {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      });

      ws.on("message", (data, isBinary) => {
        if (!isBinary) {
          ws.close(1003, "Binary Ragnarok packets only");
          tcp.destroy();
          return;
        }
        const packet = Buffer.from(data);
        if (connected && tcp.writable) {
          tcp.write(packet);
        } else {
          pendingBytes += packet.length;
          if (pendingBytes > MAX_PENDING_BYTES) {
            ws.close(1008, "Game server connection is not ready");
            tcp.destroy();
            return;
          }
          pending.push(packet);
        }
      });
      ws.on("close", () => tcp.destroy());
      ws.on("error", () => tcp.destroy());
    });
  });

  return wss;
}
