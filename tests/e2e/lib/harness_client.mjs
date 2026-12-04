import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const DEFAULT_HARNESS_BIN = path.join(
  REPO_ROOT,
  "tests/e2e/rust_harness/target/debug/rust_harness"
);

export class HarnessClient {
  constructor({ child, dataDir, banner }) {
    this._child = child;
    this._dataDir = dataDir;
    this.bridgeUrl = banner.bridgeUrl;
    this.mcpUrl = banner.mcpUrl;
    this.mcpToken = banner.mcpToken;
    this.dbPath = banner.dbPath;
    this.assetsDir = banner.assetsDir;

    this._events = [];
    this._waiters = [];
    this._sseAbort = new AbortController();
    this._closed = false;

    this._onExit = () => {
      try {
        this._child.kill("SIGKILL");
      } catch {
        // ignore
      }
      try {
        fs.rmSync(this._dataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    };
    process.once("exit", this._onExit);
  }

  static async start({ binPath, timeoutMs = 15000 } = {}) {
    const resolvedBin = binPath || process.env.XT_E2E_HARNESS_BIN || DEFAULT_HARNESS_BIN;
    if (!fs.existsSync(resolvedBin)) {
      throw new Error(
        `rust_harness binary not found at ${resolvedBin}. Build it with cargo build --offline --manifest-path tests/e2e/rust_harness/Cargo.toml --target-dir tests/e2e/rust_harness/target`
      );
    }

    const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-harness-"));
    const child = spawn(resolvedBin, ["--data-dir", dataDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderrLog = "";
    child.stderr.on("data", (chunk) => {
      stderrLog += chunk.toString("utf8");
    });

    let banner;
    try {
      banner = await new Promise((resolve, reject) => {
        const rl = readline.createInterface({ input: child.stdout });
        const timer = setTimeout(() => {
          rl.close();
          reject(new Error(`Timed out waiting for rust_harness banner. Stderr:\n${stderrLog}`));
        }, timeoutMs);

        child.once("error", (err) => {
          clearTimeout(timer);
          rl.close();
          reject(err);
        });
        child.once("exit", (code, sig) => {
          clearTimeout(timer);
          rl.close();
          reject(
            new Error(
              `rust_harness exited prematurely (code=${code}, sig=${sig}). Stderr:\n${stderrLog}`
            )
          );
        });

        rl.on("line", (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("{")) return;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed.bridgeUrl && parsed.mcpUrl) {
              clearTimeout(timer);
              rl.close();
              resolve(parsed);
            }
          } catch {
            // keep reading
          }
        });
      });
    } catch (err) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }

    const client = new HarnessClient({ child, dataDir, banner });
    await client._startSseListener(timeoutMs);
    return client;
  }

  async _startSseListener(timeoutMs) {
    const res = await fetch(`${this.bridgeUrl}/__e2e_events`, {
      headers: { Accept: "text/event-stream" },
      signal: this._sseAbort.signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to connect to SSE endpoint ${this.bridgeUrl}/__e2e_events: ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const pump = async () => {
      try {
        while (!this._closed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart());
            if (dataLines.length === 0) continue;
            const rawData = dataLines.join("\n");
            try {
              const parsed = JSON.parse(rawData);
              if (parsed && typeof parsed.event === "string") {
                this._pushEvent(parsed);
              }
            } catch {
              // ignore keep-alive or non-JSON comment frames
            }
          }
        }
      } catch {
        // aborted on close
      }
    };
    void pump();

    // Verify stream initialized within timeoutMs (headers already arrived above)
    void timeoutMs;
  }

  _pushEvent(evt) {
    this._events.push(evt);
    for (let i = this._waiters.length - 1; i >= 0; i--) {
      const w = this._waiters[i];
      if (w.eventName === evt.event && w.predicate(evt.payload)) {
        clearTimeout(w.timer);
        this._waiters.splice(i, 1);
        w.resolve(evt);
      }
    }
  }

  async invoke(cmd, args = {}) {
    const res = await fetch(`${this.bridgeUrl}/__e2e_invoke/${encodeURIComponent(cmd)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args ?? {}),
    });
    const text = await res.text();
    let parsed = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!res.ok) {
      const detail =
        parsed && typeof parsed === "object" && parsed.error
          ? parsed.error
          : text || res.statusText;
      const err = new Error(`IPC ${cmd} failed (${res.status}): ${detail}`);
      err.status = res.status;
      err.body = parsed;
      throw err;
    }
    return parsed;
  }

  async emitMenu(action) {
    const res = await fetch(`${this.bridgeUrl}/__e2e_emit_menu`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    const json = await res.json();
    if (!res.ok) {
      const err = new Error(`emitMenu(${action}) failed (${res.status}): ${json?.error || res.statusText}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }

  async mcpRequest(
    pathOrUrl,
    { method = "GET", headers = {}, body, token = this.mcpToken, useAuth = true } = {}
  ) {
    const origin = new URL(this.mcpUrl).origin;
    const targetUrl = pathOrUrl.startsWith("http")
      ? pathOrUrl
      : `${origin}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;

    const reqHeaders = { ...headers };
    if (useAuth && token && !reqHeaders.Authorization && !reqHeaders.authorization) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }

    let reqBody = body;
    if (body !== undefined && typeof body !== "string" && !(body instanceof Uint8Array)) {
      reqBody = JSON.stringify(body);
      if (!reqHeaders["Content-Type"] && !reqHeaders["content-type"]) {
        reqHeaders["Content-Type"] = "application/json";
      }
    }

    const res = await fetch(targetUrl, {
      method,
      headers: reqHeaders,
      body: reqBody,
    });
    const text = await res.text();
    let json = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return {
      status: res.status,
      headers: Object.fromEntries(res.headers.entries()),
      text,
      json,
    };
  }

  waitForEvent(eventName, predicate = () => true, timeoutMs = 5000, { fromIndex = 0 } = {}) {
    for (let i = fromIndex; i < this._events.length; i++) {
      const evt = this._events[i];
      if (evt.event === eventName && predicate(evt.payload)) {
        return Promise.resolve(evt);
      }
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        eventName,
        predicate,
        resolve,
        timer: setTimeout(() => {
          const idx = this._waiters.indexOf(waiter);
          if (idx !== -1) this._waiters.splice(idx, 1);
          reject(new Error(`Timed out (${timeoutMs}ms) waiting for SSE event "${eventName}"`));
        }, timeoutMs),
      };
      this._waiters.push(waiter);
    });
  }

  getEventCount() {
    return this._events.length;
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    process.removeListener("exit", this._onExit);
    this._sseAbort.abort();

    for (const w of this._waiters) {
      clearTimeout(w.timer);
      w.reject(new Error("HarnessClient closed"));
    }
    this._waiters = [];

    if (this._child.exitCode === null && this._child.signalCode === null) {
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            this._child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, 1500);
        this._child.once("exit", () => {
          clearTimeout(killTimer);
          resolve();
        });
        try {
          this._child.kill("SIGTERM");
        } catch {
          clearTimeout(killTimer);
          resolve();
        }
      });
    }

    await fsp.rm(this._dataDir, { recursive: true, force: true }).catch(() => {});
  }
}
