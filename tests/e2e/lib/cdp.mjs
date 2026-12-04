import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_INIT_SCRIPT_PATH = path.join(__dirname, "tauri_bridge_init.js");

function parseRevisionSuffix(dirName, prefix) {
  const rest = dirName.slice(prefix.length);
  const num = Number.parseInt(rest, 10);
  return Number.isFinite(num) ? num : -1;
}

export function findChromeBinary() {
  const envBin = process.env.XT_E2E_CHROME_BIN;
  if (envBin && fs.existsSync(envBin)) {
    return envBin;
  }

  const msPlaywrightDir = path.join(os.homedir(), "Library/Caches/ms-playwright");
  if (fs.existsSync(msPlaywrightDir)) {
    const entries = fs.readdirSync(msPlaywrightDir, { withFileTypes: true }).filter((d) => d.isDirectory());

    const headlessShellDirs = entries
      .map((d) => d.name)
      .filter((name) => name.startsWith("chromium_headless_shell-"))
      .sort((a, b) => parseRevisionSuffix(b, "chromium_headless_shell-") - parseRevisionSuffix(a, "chromium_headless_shell-"));

    for (const dir of headlessShellDirs) {
      const candidates = [
        path.join(msPlaywrightDir, dir, "chrome-headless-shell-mac-arm64/chrome-headless-shell"),
        path.join(msPlaywrightDir, dir, "chrome-headless-shell-mac-x64/chrome-headless-shell"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }

    const chromiumDirs = entries
      .map((d) => d.name)
      .filter((name) => name.startsWith("chromium-"))
      .sort((a, b) => parseRevisionSuffix(b, "chromium-") - parseRevisionSuffix(a, "chromium-"));

    for (const dir of chromiumDirs) {
      const candidates = [
        path.join(
          msPlaywrightDir,
          dir,
          "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
        ),
        path.join(
          msPlaywrightDir,
          dir,
          "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
        ),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }

  const fallback = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (fs.existsSync(fallback)) {
    return fallback;
  }

  throw new Error(
    "Unable to locate chrome-headless-shell, Chromium for Testing, or Google Chrome. Set XT_E2E_CHROME_BIN."
  );
}

const SPECIAL_KEYS = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  "[": { key: "[", code: "BracketLeft", keyCode: 219, text: "[" },
  "]": { key: "]", code: "BracketRight", keyCode: 221, text: "]" },
  "\\": { key: "\\", code: "Backslash", keyCode: 220, text: "\\" },
  "/": { key: "/", code: "Slash", keyCode: 191, text: "/" },
  ",": { key: ",", code: "Comma", keyCode: 188, text: "," },
  ".": { key: ".", code: "Period", keyCode: 190, text: "." },
  "-": { key: "-", code: "Minus", keyCode: 189, text: "-" },
  "=": { key: "=", code: "Equal", keyCode: 187, text: "=" },
};

function resolveKeyDescriptor(key) {
  if (SPECIAL_KEYS[key]) {
    return SPECIAL_KEYS[key];
  }
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const codePoint = upper.charCodeAt(0);
    if (codePoint >= 65 && codePoint <= 90) {
      return {
        key,
        code: `Key${upper}`,
        keyCode: codePoint,
        text: key,
      };
    }
    if (codePoint >= 48 && codePoint <= 57) {
      return {
        key,
        code: `Digit${upper}`,
        keyCode: codePoint,
        text: key,
      };
    }
    return {
      key,
      code: "",
      keyCode: codePoint,
      text: key,
    };
  }
  return {
    key,
    code: key,
    keyCode: 0,
  };
}

function encodeModifiers(modifiers = []) {
  let mask = 0;
  for (const mod of modifiers) {
    const m = String(mod).toLowerCase();
    if (m === "alt" || m === "option") mask |= 1;
    else if (m === "ctrl" || m === "control") mask |= 2;
    else if (m === "meta" || m === "cmd" || m === "command") mask |= 4;
    else if (m === "shift") mask |= 8;
  }
  return mask;
}

export class CdpBrowser {
  constructor({ child, userDataDir, ws, bridgeUrl }) {
    this._child = child;
    this._userDataDir = userDataDir;
    this._ws = ws;
    this._bridgeUrl = bridgeUrl || "";
    this._nextId = 1;
    this._pending = new Map();
    this._eventListeners = new Map();
    this._closed = false;
    this.consoleErrors = [];
    this.pageErrors = [];

    this._onExit = () => {
      try {
        this._child.kill("SIGKILL");
      } catch {
        // ignore
      }
      try {
        fs.rmSync(this._userDataDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    };
    process.once("exit", this._onExit);

    this._ws.addEventListener("message", (evt) => {
      let msg;
      try {
        msg = JSON.parse(typeof evt.data === "string" ? evt.data : evt.data.toString());
      } catch {
        return;
      }

      if (msg.id !== undefined) {
        const entry = this._pending.get(msg.id);
        if (entry) {
          this._pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method} error: ${msg.error.message} (${msg.error.code})`));
          } else {
            entry.resolve(msg.result ?? {});
          }
        }
        return;
      }

      if (msg.method) {
        if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
          const text = (msg.params.args || [])
            .map((a) => a.value ?? a.description ?? JSON.stringify(a))
            .join(" ");
          this.consoleErrors.push(text);
        } else if (msg.method === "Runtime.exceptionThrown") {
          const details = msg.params?.exceptionDetails;
          const text =
            details?.exception?.description ||
            details?.text ||
            JSON.stringify(details);
          this.pageErrors.push(text);
        }

        const handlers = this._eventListeners.get(msg.method);
        if (handlers) {
          for (const handler of [...handlers]) {
            handler(msg.params ?? {});
          }
        }
      }
    });
  }

  static async launch({
    bridgeUrl = "",
    windowLabel = "main",
    windowSize = "1340,850",
    timeoutMs = 15000,
  } = {}) {
    const chromeBin = findChromeBinary();
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-chrome-"));

    const args = [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--remote-debugging-port=0",
      `--window-size=${windowSize}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-dev-shm-usage",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ];

    const child = spawn(chromeBin, args, {
      stdio: ["ignore", "ignore", "pipe"],
    });

    let stderrBuffer = "";
    let browserWsUrl = null;
    try {
      browserWsUrl = await new Promise((resolve, reject) => {
        const deadline = Date.now() + timeoutMs;
        let settled = false;

        const finish = (err, val) => {
          if (settled) return;
          settled = true;
          clearInterval(pollTimer);
          clearTimeout(timeoutTimer);
          if (err) reject(err);
          else resolve(val);
        };

        const timeoutTimer = setTimeout(() => {
          finish(new Error(`Timed out waiting for Chrome DevTools port. Stderr:\n${stderrBuffer}`));
        }, timeoutMs);

        child.once("error", (err) => finish(err));
        child.once("exit", (code, sig) => {
          finish(new Error(`Chrome exited prematurely (code=${code}, sig=${sig}). Stderr:\n${stderrBuffer}`));
        });

        child.stderr.on("data", (chunk) => {
          stderrBuffer += chunk.toString("utf8");
          const match = stderrBuffer.match(/DevTools listening on (ws:\/\/[^\s]+)/);
          if (match) {
            finish(null, match[1]);
          }
        });

        const activePortFile = path.join(userDataDir, "DevToolsActivePort");
        const pollTimer = setInterval(async () => {
          if (Date.now() > deadline) return;
          try {
            const raw = await fsp.readFile(activePortFile, "utf8");
            const lines = raw.trim().split(/\r?\n/);
            if (lines.length >= 2 && /^\d+$/.test(lines[0])) {
              finish(null, `ws://127.0.0.1:${lines[0]}${lines[1].trim()}`);
            }
          } catch {
            // file not ready yet
          }
        }, 50);
      });

      const parsedWs = new URL(browserWsUrl);
      const listRes = await fetch(`http://127.0.0.1:${parsedWs.port}/json/list`);
      if (!listRes.ok) {
        throw new Error(`Failed to fetch /json/list: ${listRes.status}`);
      }
      let targets = await listRes.json();
      let pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (!pageTarget) {
        const newRes = await fetch(`http://127.0.0.1:${parsedWs.port}/json/new?about:blank`, {
          method: "PUT",
        });
        if (!newRes.ok) {
          throw new Error(`Failed to open new CDP target: ${newRes.status}`);
        }
        pageTarget = await newRes.json();
      }

      const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WebSocket connect timeout")), timeoutMs);
        ws.addEventListener(
          "open",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
        ws.addEventListener(
          "error",
          (err) => {
            clearTimeout(timer);
            reject(new Error(`WebSocket error: ${err?.message || "connection failed"}`));
          },
          { once: true }
        );
      });

      const browser = new CdpBrowser({ child, userDataDir, ws, bridgeUrl });
      await browser.send("Page.enable");
      await browser.send("Runtime.enable");
      await browser.send("DOM.enable");

      if (bridgeUrl) {
        const initScript = await fsp.readFile(BRIDGE_INIT_SCRIPT_PATH, "utf8");
        const cfgPrelude = `window.__E2E_TAURI_CONFIG__ = ${JSON.stringify({
          bridgeUrl,
          windowLabel,
          platform: "macos",
        })};\n`;
        await browser.send("Page.addScriptToEvaluateOnNewDocument", {
          source: cfgPrelude + initScript,
        });
      }

      return browser;
    } catch (err) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      await fsp.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (this._closed) {
      return Promise.reject(new Error(`CDP browser already closed (method=${method})`));
    }
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`CDP command timed out (${timeoutMs}ms): ${method}`));
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer, method });
      this._ws.send(JSON.stringify({ id, method, params }));
    });
  }

  onceCdpEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let set = this._eventListeners.get(method);
      if (!set) {
        set = new Set();
        this._eventListeners.set(method, set);
      }
      const timer = setTimeout(() => {
        set.delete(handler);
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const handler = (params) => {
        clearTimeout(timer);
        set.delete(handler);
        resolve(params);
      };
      set.add(handler);
    });
  }

  async goto(url, { timeoutMs = 15000 } = {}) {
    const loadPromise = this.onceCdpEvent("Page.loadEventFired", timeoutMs);
    await this.send("Page.navigate", { url }, timeoutMs);
    await loadPromise;
    await this.waitForFunction(
      `document.readyState === "complete"${
        this._bridgeUrl ? " && window.__E2E_BRIDGE_READY__ === true" : ""
      }`,
      { timeoutMs }
    );
  }

  async reload({ timeoutMs = 15000 } = {}) {
    const loadPromise = this.onceCdpEvent("Page.loadEventFired", timeoutMs);
    await this.send("Page.reload", { ignoreCache: true }, timeoutMs);
    await loadPromise;
    await this.waitForFunction(
      `document.readyState === "complete"${
        this._bridgeUrl ? " && window.__E2E_BRIDGE_READY__ === true" : ""
      }`,
      { timeoutMs }
    );
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Browser eval exception: ${msg}`);
    }
    return res.result?.value;
  }

  async waitForFunction(expression, { timeoutMs = 10000, intervalMs = 50 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.eval(`Boolean(${expression})`);
      if (ok) return true;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(`Timed out (${timeoutMs}ms) waiting for condition: ${expression}`);
  }

  async waitForSelector(selector, { timeoutMs = 10000, visible = false } = {}) {
    const selJson = JSON.stringify(selector);
    const expr = visible
      ? `(() => { const el = document.querySelector(${selJson}); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`
      : `Boolean(document.querySelector(${selJson}))`;
    await this.waitForFunction(expr, { timeoutMs });
  }

  async click(selector, { timeoutMs = 10000 } = {}) {
    await this.waitForSelector(selector, { timeoutMs, visible: true });
    const selJson = JSON.stringify(selector);
    const box = await this.eval(`(() => {
      const el = document.querySelector(${selJson});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!box || box.w <= 0 || box.h <= 0) {
      throw new Error(`Element not clickable (zero bounding box): ${selector}`);
    }
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
  }

  async type(text, { selector } = {}) {
    if (selector) {
      await this.click(selector);
      await this.eval(`document.querySelector(${JSON.stringify(selector)})?.focus()`);
    }
    await this.send("Input.insertText", { text: String(text) });
  }

  async pressKey(key, modifiers = []) {
    const desc = resolveKeyDescriptor(key);
    const modMask = encodeModifiers(modifiers);
    const hasCommandModifier = (modMask & (2 | 4)) !== 0;

    let commands;
    if ((modMask & 4) !== 0 && (modMask & 8) === 0 && (modMask & 1) === 0) {
      const lower = String(key).toLowerCase();
      if (lower === "a") commands = ["selectAll"];
      else if (lower === "c") commands = ["copy"];
      else if (lower === "x") commands = ["cut"];
      else if (lower === "z") commands = ["undo"];
    }

    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      modifiers: modMask,
      key: desc.key,
      code: desc.code || undefined,
      windowsVirtualKeyCode: desc.keyCode || undefined,
      nativeVirtualKeyCode: desc.keyCode || undefined,
      text: !hasCommandModifier ? desc.text : undefined,
      unmodifiedText: !hasCommandModifier ? desc.text : undefined,
      ...(commands ? { commands } : {}),
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      modifiers: modMask,
      key: desc.key,
      code: desc.code || undefined,
      windowsVirtualKeyCode: desc.keyCode || undefined,
      nativeVirtualKeyCode: desc.keyCode || undefined,
    });
  }

  async snapshotDom() {
    const dom = await this.eval(`(() => ({
      title: document.title,
      url: location.href,
      textLength: (document.body?.innerText || "").trim().length,
      bodyText: document.body?.innerText || "",
      rootHtmlLength: (document.getElementById("root")?.innerHTML || "").length
    }))()`);
    return {
      ...dom,
      consoleErrors: [...this.consoleErrors],
      pageErrors: [...this.pageErrors],
    };
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    process.removeListener("exit", this._onExit);

    for (const [, entry] of this._pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("CDP browser closed"));
    }
    this._pending.clear();

    try {
      this._ws.close();
    } catch {
      // ignore
    }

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

    await fsp.rm(this._userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}
