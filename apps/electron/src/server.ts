import { existsSync, readFileSync, statSync } from "node:fs";
import type { Server as HttpServer } from "node:http";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { app } from "../../server/src/app";
import { getDatabase } from "../../server/src/db";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json",
};

/**
 * Hostnames the embedded server may be addressed by. Requests that arrive
 * with any other Host header (for example via DNS rebinding, where a remote
 * domain resolves to 127.0.0.1) are rejected.
 */
const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);

function isAllowedHostname(hostname: string): boolean {
  return ALLOWED_HOSTNAMES.has(hostname.trim().toLowerCase());
}

/** Extracts the hostname from a Host header value, dropping any port. */
function hostHeaderHostname(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith("[")) {
    // Bracketed IPv6 literal, e.g. "[::1]:3001".
    const end = value.indexOf("]");
    return end === -1 ? value : value.slice(1, end);
  }
  const colon = value.lastIndexOf(":");
  return colon === -1 ? value : value.slice(0, colon);
}

function urlHostname(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return null;
  }
}

/**
 * Wraps the WarmPath app in guards that block cross-origin requests: the
 * Host header must address the loopback interface (DNS-rebinding defense),
 * and any Origin or Sec-Fetch-Site header must indicate a same-origin
 * browser request. Without this, any website open in the user's browser (or
 * any local process) could call the mutating /api/* routes once the port is
 * known.
 */
function createGuardedApp(): Hono {
  const guardedApp = new Hono();

  guardedApp.use("*", async (c, next) => {
    const hostHeader = c.req.header("Host");
    if (!hostHeader || !isAllowedHostname(hostHeaderHostname(hostHeader))) {
      return c.json({ error: "Forbidden host" }, 403);
    }

    const origin = c.req.header("Origin");
    if (origin !== undefined) {
      const hostname = urlHostname(origin);
      if (hostname === null || !isAllowedHostname(hostname)) {
        return c.json({ error: "Forbidden origin" }, 403);
      }
    }

    const fetchSite = c.req.header("Sec-Fetch-Site");
    if (
      fetchSite !== undefined &&
      fetchSite !== "same-origin" &&
      fetchSite !== "none"
    ) {
      return c.json({ error: "Forbidden request" }, 403);
    }

    return next();
  });

  guardedApp.route("/", app);
  return guardedApp;
}

/** Handle to the embedded server, used to shut it down cleanly on quit. */
export interface ServerHandle {
  /** The port the server is listening on. */
  port: number;
  /** Stops the HTTP listener and closes the database connection. */
  close: () => void;
}

/**
 * Start the Hono server under Node.js with static file serving for the
 * pre-built React client.
 */
export function startServer(
  clientDistDir: string,
  port = 0
): Promise<ServerHandle> {
  getDatabase();

  const clientIndexPath = path.join(clientDistDir, "index.html");

  app.get("*", (c) => {
    const requestPath = c.req.path;

    if (requestPath.startsWith("/api")) {
      return c.notFound();
    }

    if (!existsSync(clientIndexPath)) {
      return c.text("Client bundle not found.", 503);
    }

    const relativePath =
      requestPath === "/" ? "index.html" : requestPath.replace(/^\/+/, "");
    const resolvedPath = path.resolve(clientDistDir, relativePath);
    const insideClientDist =
      resolvedPath === clientDistDir ||
      resolvedPath.startsWith(`${clientDistDir}${path.sep}`);

    if (!insideClientDist) {
      return c.notFound();
    }

    if (existsSync(resolvedPath) && statSync(resolvedPath).isFile()) {
      const content = readFileSync(resolvedPath);
      const ext = path.extname(resolvedPath).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
      return new Response(content, {
        headers: { "Content-Type": contentType },
      });
    }

    if (path.extname(relativePath).length > 0) {
      return c.notFound();
    }

    const indexContent = readFileSync(clientIndexPath);
    return new Response(indexContent, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  });

  // Mount the fully-configured app under the request guards. Hono snapshots
  // the sub-app's routes at mount time, so this must happen after all of
  // the app's own route registrations above.
  const guardedApp = createGuardedApp();

  return new Promise<ServerHandle>((resolve, reject) => {
    const server = serve(
      { fetch: guardedApp.fetch, port, hostname: "127.0.0.1" },
      (info) => {
        console.log(
          `WarmPath server running at http://127.0.0.1:${info.port}`
        );
        resolve({
          port: info.port,
          close: () => {
            // With a port (not http2) the adapter creates a plain HTTP
            // server; stop it and destroy idle keep-alive sockets.
            const httpServer = server as HttpServer;
            httpServer.close();
            httpServer.closeAllConnections();
            try {
              getDatabase().close();
            } catch {
              // Ignore close errors during shutdown.
            }
          },
        });
      }
    );

    server.on("error", (err) => {
      reject(err);
    });
  });
}
