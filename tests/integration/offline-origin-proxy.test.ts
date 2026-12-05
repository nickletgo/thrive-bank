import { createHash } from "node:crypto";
import http from "node:http";
import { once } from "node:events";
import type { Socket } from "node:net";

import { expect, test } from "vitest";

import { withOfflineOrigin } from "../support/offline-origin-proxy";

test("the online offline-test origin forwards a real WebSocket handshake and data", async () => {
  await withWebSocketServer(async (upstream) => {
    await withOfflineOrigin(upstream, async (connection) => {
      const socket = new WebSocket(connection.url.replace("http:", "ws:") + "/_next/hmr");
      try {
        const message = await websocketMessage(socket);
        expect(message).toBe("ready");
        const echo = websocketMessage(socket);
        socket.send("ping");
        expect(await echo).toBe("echo");
      } finally {
        socket.close();
      }
    });
  });
});

test("going offline disconnects an established WebSocket and reconnect restores it", async () => {
  await withWebSocketServer(async (upstream) => {
    await withOfflineOrigin(upstream, async (connection) => {
      const url = connection.url.replace("http:", "ws:") + "/_next/hmr";
      const socket = new WebSocket(url);
      expect(await websocketMessage(socket)).toBe("ready");
      const closed = websocketClosed(socket);
      connection.setOffline(true);
      expect(await closed).toBe("closed");
      const offlineSocket = new WebSocket(url);
      expect(await websocketMessage(offlineSocket)).toBe("handshake failed");
      connection.setOffline(false);
      const reconnected = new WebSocket(url);
      try {
        expect(await websocketMessage(reconnected)).toBe("ready");
      } finally {
        reconnected.close();
      }
    });
  });
});

test("fixture teardown closes upgraded connections on both sides", async () => {
  await withWebSocketServer(async (upstream, sockets) => {
    let closed!: Promise<string>;
    await withOfflineOrigin(upstream, async (connection) => {
      const socket = new WebSocket(connection.url.replace("http:", "ws:") + "/_next/hmr");
      expect(await websocketMessage(socket)).toBe("ready");
      closed = websocketClosed(socket);
    });
    expect(await closed).toBe("closed");
    await expect.poll(() => sockets.size).toBe(0);
  });
});

test("going offline cancels an unfinished upstream WebSocket handshake", async () => {
  await withWebSocketServer(async (upstream, sockets) => {
    await withOfflineOrigin(upstream, async (connection) => {
      const socket = new WebSocket(connection.url.replace("http:", "ws:") + "/stall");
      await expect.poll(() => sockets.size).toBe(1);
      const failed = websocketMessage(socket);
      connection.setOffline(true);
      expect(await failed).toBe("handshake failed");
      await expect.poll(() => sockets.size).toBe(0);
    });
  });
});

test("HTTP remains reachable online and fails while offline", async () => {
  await withWebSocketServer(async (upstream) => {
    await withOfflineOrigin(upstream, async (connection) => {
      expect(await fetch(connection.url).then((response) => response.text())).toBe("online");
      connection.setOffline(true);
      await expect(fetch(connection.url)).rejects.toMatchObject({
        cause: { code: "ECONNREFUSED" },
      });
      connection.setOffline(false);
      expect(await fetch(connection.url).then((response) => response.text())).toBe("online");
    });
  });
});

test("navigation-only holds do not capture a concurrent background HTTP request", async () => {
  await withWebSocketServer(async (upstream) => {
    await withOfflineOrigin(upstream, async (connection) => {
      const held = connection.holdNextResponse("/home", { navigationOnly: true });
      expect(await fetch(`${connection.url}/home`).then((response) => response.text())).toBe("online");
      const navigation = httpGet(`${connection.url}/home`, { "sec-fetch-mode": "navigate" });
      await held.started;
      held.release();
      expect(await navigation).toBe("online");
    });
  });
});

test("a lost accepted response disconnects the WebSocket as well as future HTTP requests", async () => {
  await withWebSocketServer(async (upstream) => {
    await withOfflineOrigin(upstream, async (connection) => {
      const socket = new WebSocket(connection.url.replace("http:", "ws:") + "/_next/hmr");
      expect(await websocketMessage(socket)).toBe("ready");
      const closed = websocketClosed(socket);
      const lost = connection.loseNextResponse("/commands");
      const response = fetch(`${connection.url}/commands`, { method: "POST" });
      await expect(response).rejects.toThrow();
      await lost;
      expect(await closed).toBe("closed");
      await expect(fetch(connection.url)).rejects.toThrow();
    });
  });
});

function httpGet(url: string, headers: Record<string, string>) {
  return new Promise<string>((resolve, reject) => {
    http.get(url, { headers }, (response) => {
      let body = "";
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve(body));
    }).on("error", reject);
  });
}

function websocketClosed(socket: WebSocket) {
  return new Promise<string>((resolve) => {
    const timer = setTimeout(() => {
      socket.close();
      resolve("connection remained open");
    }, 1_000);
    socket.addEventListener("close", () => {
      clearTimeout(timer);
      resolve("closed");
    }, { once: true });
  });
}

async function websocketMessage(socket: WebSocket) {
  return new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve("handshake stalled"), 1_000);
    socket.addEventListener("message", (event) => {
      clearTimeout(timer);
      resolve(String(event.data));
    }, { once: true });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      resolve("handshake failed");
    }, { once: true });
  });
}

async function withWebSocketServer(run: (url: string, sockets: Set<Socket>) => Promise<void>) {
  const sockets = new Set<Socket>();
  const server = http.createServer((_request, response) => response.end("online"));
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.once("end", () => socket.end());
  });
  server.on("upgrade", (request, socket) => {
    if (request.url === "/stall") return;
    const key = request.headers["sec-websocket-key"];
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.write(Buffer.from([0x81, 5, ...Buffer.from("ready")]));
    socket.on("data", () => socket.write(Buffer.from([0x81, 4, ...Buffer.from("echo")])));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port.");
  try {
    await run(`http://127.0.0.1:${address.port}`, sockets);
  } finally {
    const closed = once(server, "close");
    server.close();
    sockets.forEach((socket) => socket.destroy());
    await closed;
  }
}
