import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

export async function startStaticServer({
  rootDir = path.resolve(REPO_ROOT, "dist"),
  host = "127.0.0.1",
  port = 0,
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const indexHtmlPath = path.join(resolvedRoot, "index.html");
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(
      `Static root is missing index.html at ${indexHtmlPath}. Run "npm run build" first.`
    );
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || "/", `http://${host}`);
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(reqUrl.pathname);
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad Request");
        return;
      }

      const relPath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
      const candidate = path.resolve(resolvedRoot, relPath);
      if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }

      let targetFile = candidate;
      let stat = null;
      try {
        stat = await fsp.stat(targetFile);
      } catch {
        stat = null;
      }

      if (stat && stat.isDirectory()) {
        targetFile = path.join(targetFile, "index.html");
        try {
          stat = await fsp.stat(targetFile);
        } catch {
          stat = null;
        }
      }

      if (!stat || !stat.isFile()) {
        if (path.extname(relPath)) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
        targetFile = indexHtmlPath;
      }

      const ext = path.extname(targetFile).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      const data = await fsp.readFile(targetFile);
      res.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      });
      res.end(data);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(err instanceof Error ? err.message : String(err));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : port;

  return {
    url: `http://${host}:${boundPort}`,
    port: boundPort,
    rootDir: resolvedRoot,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
