import http from "node:http";
import type { Duplex } from "node:stream";

export type OriginConnection = {
  url: string;
  setOffline: (offline: boolean) => void;
  holdNextResponse: (pathSuffix: string, options?: { navigationOnly?: boolean }) => {
    started: Promise<void>;
    release: () => void;
  };
  loseNextResponse: (pathSuffix: string) => Promise<void>;
};

export async function withOfflineOrigin(
  upstreamUrl: string,
  runWithConnection: (connection: OriginConnection) => Promise<void>,
) {
  const upstream = new URL(upstreamUrl);
  if (upstream.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(upstream.hostname)) {
    throw new Error("Offline browser tests require a local HTTP test server.");
  }
  let offline = false;
  let port = 0;
  let lostResponse: { pathSuffix: string; lost: () => void } | undefined;
  let heldResponse: {
    pathSuffix: string;
    navigationOnly: boolean;
    captured: () => void;
    released: Promise<void>;
  } | undefined;
  const releases = new Set<() => void>();
  const upgradedSockets = new Set<Duplex>();
  function trackUpgrade(socket: Duplex) {
    upgradedSockets.add(socket);
    socket.once("close", () => upgradedSockets.delete(socket));
  }
  function setOffline(value: boolean) {
    offline = value;
    if (offline) {
      upgradedSockets.forEach((socket) => socket.destroy());
      // Refuse new connections: WebKit can stall service-worker fetches on repeated TCP resets.
      server.close();
    } else if (!server.listening) {
      server.listen(port, "127.0.0.1");
    }
  }
  const server = http.createServer((request, response) => {
    if (offline) {
      response.destroy();
      return;
    }
    const forwarded = http.request(new URL(request.url ?? "/", upstream), {
      method: request.method,
      headers: {
        ...request.headers,
        host: upstream.host,
        ...(request.headers.origin ? { origin: upstream.origin } : {}),
      },
    }, (result) => {
      if (lostResponse &&
        new URL(request.url ?? "/", upstream).pathname.endsWith(lostResponse.pathSuffix)) {
        const lost = lostResponse;
        lostResponse = undefined;
        result.resume();
        result.on("end", () => {
          setOffline(true);
          response.destroy();
          lost.lost();
        });
        return;
      }
      const held = heldResponse;
      if (held && new URL(request.url ?? "/", upstream).pathname.endsWith(held.pathSuffix) &&
        (!held.navigationOnly || request.headers["sec-fetch-mode"] === "navigate")) {
        heldResponse = undefined;
        const chunks: Buffer[] = [];
        result.on("data", (chunk: Buffer) => chunks.push(chunk));
        result.on("end", () => {
          held.captured();
          void held.released.then(() => {
            if (!response.destroyed) {
              response.writeHead(result.statusCode ?? 502, result.headers);
              response.end(Buffer.concat(chunks));
            }
          });
        });
        return;
      }
      response.writeHead(result.statusCode ?? 502, result.headers);
      result.pipe(response);
    });
    forwarded.on("error", (error) => {
      console.error("The offline-test origin proxy failed.", error);
      response.destroy(error);
    });
    request.pipe(forwarded);
  });
  // Development HMR uses a persistent connection, not an HTTP response body.
  server.on("upgrade", (request, socket, head) => {
    if (offline) {
      socket.destroy();
      return;
    }
    trackUpgrade(socket);
    const forwarded = http.request(new URL(request.url ?? "/", upstream), {
      method: request.method,
      headers: {
        ...request.headers,
        host: upstream.host,
        ...(request.headers.origin ? { origin: upstream.origin } : {}),
      },
    });
    socket.once("close", () => forwarded.destroy());
    socket.on("error", () => forwarded.destroy());
    function forwardingFailed(error: Error) {
      if (!socket.destroyed) {
        console.error("The offline-test origin proxy failed.", error);
        socket.destroy();
      }
    }
    forwarded.on("error", forwardingFailed);
    function writeHeaders(result: http.IncomingMessage) {
      socket.write(
        `HTTP/${result.httpVersion} ${result.statusCode} ${result.statusMessage}\r\n` +
        result.rawHeaders.reduce((headers, value, index) =>
          headers + value + (index % 2 === 0 ? ": " : "\r\n"), "") + "\r\n",
      );
    }
    forwarded.on("upgrade", (result, upstreamSocket, upstreamHead) => {
      if (socket.destroyed) {
        upstreamSocket.destroy();
        return;
      }
      trackUpgrade(upstreamSocket);
      socket.once("close", () => upstreamSocket.destroy());
      upstreamSocket.once("close", () => socket.destroy());
      upstreamSocket.on("error", forwardingFailed);
      writeHeaders(result);
      if (upstreamHead.length) socket.write(upstreamHead);
      if (head.length) upstreamSocket.write(head);
      socket.pipe(upstreamSocket).pipe(socket);
    });
    forwarded.on("response", (result) => {
      writeHeaders(result);
      result.pipe(socket);
    });
    forwarded.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("The offline-test proxy did not acquire a TCP port.");
  }
  port = address.port;
  try {
    await runWithConnection({
      url: `http://127.0.0.1:${address.port}`,
      setOffline,
      loseNextResponse: (pathSuffix) => {
        if (lostResponse) throw new Error("A response is already waiting to be lost.");
        return new Promise<void>((lost) => { lostResponse = { pathSuffix, lost }; });
      },
      holdNextResponse: (pathSuffix, { navigationOnly = false } = {}) => {
        if (heldResponse) {
          throw new Error("A response is already waiting to be held.");
        }
        let captured!: () => void;
        let release!: () => void;
        const started = new Promise<void>((resolve) => { captured = resolve; });
        const released = new Promise<void>((resolve) => { release = resolve; });
        heldResponse = { pathSuffix, navigationOnly, captured, released };
        releases.add(release);
        return { started, release };
      },
    });
  } finally {
    setOffline(true);
    releases.forEach((release) => release());
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  }
}
