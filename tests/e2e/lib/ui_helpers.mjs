import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CdpBrowser } from "./cdp.mjs";
import { HarnessClient } from "./harness_client.mjs";
import { startStaticServer } from "./static_server.mjs";

export const DEFAULT_UI_TIMEOUT_MS = 1500;
export const DEFAULT_HYDRATE_TIMEOUT_MS = 8000;
export const DEFAULT_PERSIST_TIMEOUT_MS = 5000;

const MODIFIER_MAP = {
  alt: 1,
  option: 1,
  opt: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

const EXTENDED_KEYS = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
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
  "+": { key: "+", code: "Equal", keyCode: 187, text: "+" },
  ";": { key: ";", code: "Semicolon", keyCode: 186, text: ";" },
  "'": { key: "'", code: "Quote", keyCode: 222, text: "'" },
  "`": { key: "`", code: "Backquote", keyCode: 192, text: "`" },
};

function parseCombo(combo) {
  const raw = String(combo);
  if (raw === "+") {
    return { modifiers: [], key: "+" };
  }
  if (raw.endsWith("++")) {
    const prefix = raw.slice(0, -2);
    const modifiers = prefix.length > 0 ? prefix.split("+").filter(Boolean) : [];
    return { modifiers, key: "+" };
  }
  const parts = raw.split("+");
  if (parts.length === 1) {
    return { modifiers: [], key: parts[0] };
  }
  const key = parts.pop();
  return { modifiers: parts.filter(Boolean), key };
}

function resolveShortcutDescriptor(key, modMask) {
  if (EXTENDED_KEYS[key]) {
    return EXTENDED_KEYS[key];
  }
  if (key.length === 1) {
    const upper = key.toUpperCase();
    const lower = key.toLowerCase();
    const codePoint = upper.charCodeAt(0);
    if (codePoint >= 65 && codePoint <= 90) {
      const shifted = (modMask & 8) !== 0;
      const effectiveKey = shifted ? upper : lower;
      return {
        key: effectiveKey,
        code: `Key${upper}`,
        keyCode: codePoint,
        text: effectiveKey,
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

export async function pressShortcut(browser, combo, { repeat = 1 } = {}) {
  const { modifiers, key } = parseCombo(combo);
  let modMask = 0;
  for (const mod of modifiers) {
    const bit = MODIFIER_MAP[String(mod).toLowerCase()];
    if (!bit) {
      throw new Error(`Unknown modifier "${mod}" in shortcut "${combo}"`);
    }
    modMask |= bit;
  }

  const desc = resolveShortcutDescriptor(key, modMask);
  const hasCommandModifier = (modMask & (2 | 4)) !== 0;

  let commands;
  if ((modMask & 4) !== 0 && (modMask & 1) === 0) {
    const lower = String(key).toLowerCase();
    if ((modMask & 8) === 0) {
      if (lower === "a") commands = ["selectAll"];
      else if (lower === "c") commands = ["copy"];
      else if (lower === "x") commands = ["cut"];
      else if (lower === "v") commands = ["paste"];
      else if (lower === "z") commands = ["undo"];
    } else if (lower === "z") {
      commands = ["redo"];
    }
  }

  for (let i = 0; i < repeat; i++) {
    await browser.send("Input.dispatchKeyEvent", {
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
    await browser.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      modifiers: modMask,
      key: desc.key,
      code: desc.code || undefined,
      windowsVirtualKeyCode: desc.keyCode || undefined,
      nativeVirtualKeyCode: desc.keyCode || undefined,
    });
  }
}

export async function waitForAppHydrated(
  browser,
  { requireEditor = false, timeoutMs = DEFAULT_HYDRATE_TIMEOUT_MS } = {}
) {
  await browser.waitForFunction(
    `(() => {
      if (window.__E2E_BRIDGE_READY__ !== true) return false;
      if (typeof EventSource !== "undefined" && window.__E2E_SSE_STATE__ !== 1) return false;
      const root = document.getElementById("root");
      if (!root || root.children.length === 0) return false;
      if (!document.querySelector("aside, main, [role='main']")) return false;
      if (${requireEditor ? "true" : "false"} && !document.querySelector('.ProseMirror, [contenteditable="true"]')) return false;
      return true;
    })()`,
    { timeoutMs, intervalMs: 40 }
  );
}

const PRELUDE_TEST_HOOKS_SCRIPT = `(() => {
  if (window.__E2E_HOOKS_INSTALLED__) return;
  window.__E2E_HOOKS_INSTALLED__ = true;
  window.__E2E_PRINT_CALLS__ = 0;
  window.print = () => { window.__E2E_PRINT_CALLS__ += 1; };
  window.__E2E_DOWNLOADS__ = [];
  const blobRegistry = new Map();
  const origCreateObjectURL = URL.createObjectURL?.bind(URL);
  if (origCreateObjectURL) {
    URL.createObjectURL = (obj) => {
      const url = origCreateObjectURL(obj);
      if (obj && typeof obj.text === "function") {
        blobRegistry.set(url, obj);
      }
      return url;
    };
  }
  window.__E2E_GET_LAST_DOWNLOAD_TEXT__ = async () => {
    const last = window.__E2E_DOWNLOADS__[window.__E2E_DOWNLOADS__.length - 1];
    if (!last) return "";
    if (last.blobObj && typeof last.blobObj.text === "function") {
      return await last.blobObj.text();
    }
    return last.blob?.text || "";
  };
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute("download") || (this.href && this.href.startsWith("blob:"))) {
      const blobObj = blobRegistry.get(this.href) || null;
      window.__E2E_DOWNLOADS__.push({
        download: this.getAttribute("download") || "",
        href: this.href || "",
        blobObj,
      });
    }
    return origAnchorClick.apply(this, arguments);
  };
  window.__E2E_CLIPBOARD_WRITES__ = [];
  try {
    const clip = navigator.clipboard;
    if (clip && typeof clip.writeText === "function") {
      const origWriteText = clip.writeText.bind(clip);
      clip.writeText = async (text) => {
        window.__E2E_CLIPBOARD_WRITES__.push(String(text));
        try {
          return await origWriteText(text);
        } catch {
          return undefined;
        }
      };
    }
  } catch {
    // ignore clipboard hook failures
  }
})();`;

export async function launchAppSession({
  staticServer = null,
  windowSize = "1340,850",
  timeoutMs = 15000,
  requireEditor = false,
  grantClipboard = true,
  stubPrint = true,
  captureDownloads = true,
  seedFn = null,
} = {}) {
  let harness = null;
  let ownStaticServer = null;
  let browser = null;
  let closed = false;

  try {
    harness = await HarnessClient.start({ timeoutMs });
    if (!staticServer) {
      ownStaticServer = await startStaticServer();
    }
    const activeStaticServer = staticServer || ownStaticServer;

    if (typeof seedFn === "function") {
      await seedFn(harness);
    }

    browser = await CdpBrowser.launch({
      bridgeUrl: harness.bridgeUrl,
      windowSize,
      timeoutMs,
    });

    if (stubPrint || captureDownloads) {
      await browser.send("Page.addScriptToEvaluateOnNewDocument", {
        source: PRELUDE_TEST_HOOKS_SCRIPT,
      });
    }

    if (grantClipboard) {
      await browser
        .send("Browser.grantPermissions", {
          permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
          origin: activeStaticServer.url,
        })
        .catch(() => {});
    }

    await browser.goto(activeStaticServer.url, { timeoutMs });
    await waitForAppHydrated(browser, {
      requireEditor,
      timeoutMs: Math.min(timeoutMs, DEFAULT_HYDRATE_TIMEOUT_MS),
    });

    let errorCheckpoint = {
      console: browser.consoleErrors.length,
      page: browser.pageErrors.length,
    };

    const session = {
      harness,
      staticServer: activeStaticServer,
      browser,
      url: activeStaticServer.url,

      markErrorCheckpoint() {
        errorCheckpoint = {
          console: browser.consoleErrors.length,
          page: browser.pageErrors.length,
        };
      },

      getNewErrors() {
        return {
          consoleErrors: browser.consoleErrors.slice(errorCheckpoint.console),
          pageErrors: browser.pageErrors.slice(errorCheckpoint.page),
        };
      },

      async assertNoNewErrors(label = "") {
        const { consoleErrors, pageErrors } = session.getNewErrors();
        errorCheckpoint = {
          console: browser.consoleErrors.length,
          page: browser.pageErrors.length,
        };
        const prefix = label ? `[${label}] ` : "";
        assert.equal(
          consoleErrors.length,
          0,
          `${prefix}Unexpected console errors: ${consoleErrors.join(" | ")}`
        );
        assert.equal(
          pageErrors.length,
          0,
          `${prefix}Unexpected page errors: ${pageErrors.join(" | ")}`
        );
      },

      async reload({ requireEditor: reqEd = false, timeoutMs: reloadTimeout = 10000 } = {}) {
        await browser.reload({ timeoutMs: reloadTimeout });
        await waitForAppHydrated(browser, {
          requireEditor: reqEd,
          timeoutMs: Math.min(reloadTimeout, DEFAULT_HYDRATE_TIMEOUT_MS),
        });
      },

      async resetUiState() {
        try {
          const overlaySelector =
            '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';
          for (let attempt = 0; attempt < 2; attempt++) {
            const hasVisibleOverlay = await browser.eval(`(() => {
              const els = Array.from(document.querySelectorAll(${JSON.stringify(overlaySelector)}));
              return els.some((el) => {
                const st = window.getComputedStyle(el);
                if (!st || st.display === "none" || st.visibility === "hidden" || Number.parseFloat(st.opacity || "1") === 0) return false;
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              });
            })()`);
            if (!hasVisibleOverlay) break;
            await pressShortcut(browser, "Escape");
            await new Promise((r) => setTimeout(r, 180));
          }
          // Wait for Framer Motion AnimatePresence exit overlays to finish unmounting
          await browser
            .waitForFunction(
              `document.querySelector(${JSON.stringify(overlaySelector)}) === null`,
              { timeoutMs: 1000, intervalMs: 35 }
            )
            .catch(() => {});

          const inBlockSelect = await browser.eval(
            `Boolean(document.querySelector('[data-block-selected-mode="true"], .ProseMirror [data-craft-selected-block="true"]'))`
          );
          if (inBlockSelect) {
            await pressShortcut(browser, "Escape");
            await new Promise((r) => setTimeout(r, 80));
          }
        } catch {
          // best effort
        }
      },

      async close() {
        if (closed) return;
        closed = true;
        await Promise.allSettled([
          browser ? browser.close() : Promise.resolve(),
          ownStaticServer ? ownStaticServer.close() : Promise.resolve(),
          harness ? harness.close() : Promise.resolve(),
        ]);
      },
    };

    return session;
  } catch (err) {
    await Promise.allSettled([
      browser ? browser.close() : Promise.resolve(),
      ownStaticServer ? ownStaticServer.close() : Promise.resolve(),
      harness ? harness.close() : Promise.resolve(),
    ]);
    throw err;
  }
}

function serializeMatcher(textOrRegex) {
  if (textOrRegex instanceof RegExp) {
    return {
      source: textOrRegex.source,
      flags: textOrRegex.flags.replace("g", ""),
      isRegex: true,
    };
  }
  return {
    text: String(textOrRegex),
    isRegex: false,
  };
}

const MATCHER_HELPER_JS = `
  const isElVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity || "1") === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const scrollIntoViewIfNeeded = (el) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) {
      el.scrollIntoView({ block: "center", inline: "center" });
    }
  };
  const matchesPattern = (actual, spec, exact) => {
    const normalized = String(actual || "").replace(/\\s+/g, " ").trim();
    if (spec.isRegex) {
      return new RegExp(spec.source, spec.flags).test(normalized);
    }
    if (exact) return normalized === spec.text.trim();
    return normalized.includes(spec.text);
  };
`;

const ACTIVE_EDITOR_HELPER_JS = `
  const findActiveEditor = (selector = ".ProseMirror, [contenteditable='true']") => {
    const isVis = (el) => {
      if (!el || !el.isConnected) return false;
      if (el.closest('[inert], [aria-hidden="true"]')) return false;
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || Number.parseFloat(st.opacity || "1") === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const editablePm = Array.from(document.querySelectorAll('.ProseMirror[contenteditable="true"]')).filter(isVis);
    if (editablePm.length > 0) return editablePm[editablePm.length - 1];
    const anyPm = Array.from(document.querySelectorAll('.ProseMirror')).filter(isVis);
    if (anyPm.length > 0) return anyPm[anyPm.length - 1];
    const matches = Array.from(document.querySelectorAll(selector)).filter(isVis);
    return matches.length > 0 ? matches[matches.length - 1] : null;
  };
`;

async function clickBox(browser, box, { button = "left", modifiers = 0 } = {}) {
  await browser.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x,
    y: box.y,
    modifiers,
  });
  await browser.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: box.x,
    y: box.y,
    button,
    clickCount: 1,
    modifiers,
  });
  await browser.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: box.x,
    y: box.y,
    button,
    clickCount: 1,
    modifiers,
  });
}

async function pollForBox(browser, buildExpr, description, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let prevBox = null;
  while (Date.now() < deadline) {
    const box = await browser.eval(buildExpr);
    if (box && box.w > 0 && box.h > 0) {
      if (
        prevBox &&
        Math.abs(box.x - prevBox.x) < 1.5 &&
        Math.abs(box.y - prevBox.y) < 1.5 &&
        Math.abs(box.w - prevBox.w) < 1.5 &&
        Math.abs(box.h - prevBox.h) < 1.5
      ) {
        return box;
      }
      prevBox = box;
      await new Promise((r) => setTimeout(r, 35));
      continue;
    }
    prevBox = null;
    await new Promise((r) => setTimeout(r, 40));
  }
  if (prevBox && prevBox.w > 0 && prevBox.h > 0) {
    return prevBox;
  }
  throw new Error(`Timed out (${timeoutMs}ms) locating visible ${description}`);
}

export async function isVisible(browser, selector) {
  return Boolean(
    await browser.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || !el.isConnected) return false;
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || Number.parseFloat(st.opacity || "1") === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })()`)
  );
}

export async function waitForVisible(browser, selector, { timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}) {
  await browser.waitForFunction(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || !el.isConnected) return false;
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || Number.parseFloat(st.opacity || "1") === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })()`,
    { timeoutMs, intervalMs: 40 }
  );
}

export async function waitForHidden(browser, selector, { timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}) {
  await browser.waitForFunction(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || !el.isConnected) return true;
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || Number.parseFloat(st.opacity || "1") === 0) return true;
      const r = el.getBoundingClientRect();
      return r.width <= 0 || r.height <= 0;
    })()`,
    { timeoutMs, intervalMs: 40 }
  );
}

export async function waitForText(
  browser,
  textOrRegex,
  { rootSelector = "body", timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  const spec = serializeMatcher(textOrRegex);
  await browser.waitForFunction(
    `(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      const sel = ${JSON.stringify(rootSelector)};
      const root = sel === ".ProseMirror" ? findActiveEditor() : document.querySelector(sel);
      if (!root) return false;
      const txt = root.innerText || "";
      const spec = ${JSON.stringify(spec)};
      if (spec.isRegex) return new RegExp(spec.source, spec.flags).test(txt);
      return txt.includes(spec.text);
    })()`,
    { timeoutMs, intervalMs: 40 }
  );
}

export async function waitForTextGone(
  browser,
  textOrRegex,
  { rootSelector = "body", timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  const spec = serializeMatcher(textOrRegex);
  await browser.waitForFunction(
    `(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      const sel = ${JSON.stringify(rootSelector)};
      const root = sel === ".ProseMirror" ? findActiveEditor() : document.querySelector(sel);
      if (!root) return true;
      const txt = root.innerText || "";
      const spec = ${JSON.stringify(spec)};
      if (spec.isRegex) return !new RegExp(spec.source, spec.flags).test(txt);
      return !txt.includes(spec.text);
    })()`,
    { timeoutMs, intervalMs: 40 }
  );
}

export async function clickByRole(
  browser,
  role,
  namePattern,
  { exact = false, index = 0, rootSelector = "body", timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  const spec = serializeMatcher(namePattern);
  const roleTagFallback =
    role === "button"
      ? "button, [role='button']"
      : role === "link"
        ? "a, [role='link']"
        : role === "checkbox"
          ? "input[type='checkbox'], [role='checkbox']"
          : `[role=${JSON.stringify(role)}]`;

  const expr = `(() => {
    ${MATCHER_HELPER_JS}
    const root = document.querySelector(${JSON.stringify(rootSelector)}) || document.body;
    const spec = ${JSON.stringify(spec)};
    const candidates = Array.from(root.querySelectorAll(${JSON.stringify(roleTagFallback)})).filter((el) => {
      if (!isElVisible(el)) return false;
      const accName = el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || el.textContent || "";
      return matchesPattern(accName, spec, ${Boolean(exact)});
    });
    const target = candidates[${index}];
    if (!target) return null;
    scrollIntoViewIfNeeded(target);
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`;

  const box = await pollForBox(browser, expr, `role="${role}" name=${String(namePattern)}`, timeoutMs);
  await clickBox(browser, box);
}

export async function clickByText(
  browser,
  textOrRegex,
  {
    selector = "button, a, [role='button'], [role='menuitem'], [role='tab'], [role='option'], li, div, span",
    exact = false,
    index = 0,
    rootSelector = "body",
    timeoutMs = DEFAULT_UI_TIMEOUT_MS,
  } = {}
) {
  const spec = serializeMatcher(textOrRegex);
  const expr = `(() => {
    ${MATCHER_HELPER_JS}
    ${ACTIVE_EDITOR_HELPER_JS}
    const sel = ${JSON.stringify(rootSelector)};
    const root = (sel === ".ProseMirror" ? findActiveEditor() : document.querySelector(sel)) || document.body;
    const spec = ${JSON.stringify(spec)};
    const all = Array.from(root.querySelectorAll(${JSON.stringify(selector)})).filter((el) => {
      if (!isElVisible(el)) return false;
      const txt = el.innerText || el.textContent || "";
      return matchesPattern(txt, spec, ${Boolean(exact)});
    });
    const innermost = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
    const list = innermost.length > 0 ? innermost : all;
    const target = list[${index}];
    if (!target) return null;
    scrollIntoViewIfNeeded(target);
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`;

  const box = await pollForBox(browser, expr, `text=${String(textOrRegex)}`, timeoutMs);
  await clickBox(browser, box);
}

export async function clickByAriaLabel(
  browser,
  labelOrRegex,
  { exact = false, index = 0, rootSelector = "body", timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  const spec = serializeMatcher(labelOrRegex);
  const expr = `(() => {
    ${MATCHER_HELPER_JS}
    const root = document.querySelector(${JSON.stringify(rootSelector)}) || document.body;
    const spec = ${JSON.stringify(spec)};
    const allMatches = Array.from(root.querySelectorAll("[aria-label]")).filter((el) => {
      if (!isElVisible(el)) return false;
      return matchesPattern(el.getAttribute("aria-label") || "", spec, ${Boolean(exact)});
    });
    const exactMatches = !spec.isRegex && !${Boolean(exact)}
      ? allMatches.filter((el) => (el.getAttribute("aria-label") || "").trim() === spec.text.trim())
      : [];
    const pool = exactMatches.length > 0 ? exactMatches : allMatches;
    const innermost = pool.filter((el) => !pool.some((other) => other !== el && el.contains(other)));
    const matches = innermost.length > 0 ? innermost : pool;
    const target = matches[${index}];
    if (!target) return null;
    scrollIntoViewIfNeeded(target);
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`;

  const box = await pollForBox(browser, expr, `aria-label=${String(labelOrRegex)}`, timeoutMs);
  await clickBox(browser, box);
}

export async function clickByPlaceholder(
  browser,
  placeholderOrRegex,
  { exact = false, index = 0, rootSelector = "body", timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  const spec = serializeMatcher(placeholderOrRegex);
  const expr = `(() => {
    ${MATCHER_HELPER_JS}
    const root = document.querySelector(${JSON.stringify(rootSelector)}) || document.body;
    const spec = ${JSON.stringify(spec)};
    const matches = Array.from(root.querySelectorAll("[placeholder]")).filter((el) => {
      if (!isElVisible(el)) return false;
      return matchesPattern(el.getAttribute("placeholder") || "", spec, ${Boolean(exact)});
    });
    const target = matches[${index}];
    if (!target) return null;
    scrollIntoViewIfNeeded(target);
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`;

  const box = await pollForBox(browser, expr, `placeholder=${String(placeholderOrRegex)}`, timeoutMs);
  await clickBox(browser, box);
}

async function locateTargetBox(
  browser,
  selectorOrText,
  { byText = false, exact = false, index = 0, timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  if (!byText) {
    const expr = `(() => {
      ${MATCHER_HELPER_JS}
      const el = document.querySelectorAll(${JSON.stringify(selectorOrText)})[${index}];
      if (!isElVisible(el)) return null;
      scrollIntoViewIfNeeded(el);
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`;
    return pollForBox(browser, expr, `selector=${selectorOrText}`, timeoutMs);
  }
  const spec = serializeMatcher(selectorOrText);
  const expr = `(() => {
    ${MATCHER_HELPER_JS}
    const spec = ${JSON.stringify(spec)};
    const all = Array.from(document.querySelectorAll("button, a, p, li, div, span, [data-block-id]")).filter((el) => {
      if (!isElVisible(el)) return false;
      return matchesPattern(el.innerText || el.textContent || "", spec, ${Boolean(exact)});
    });
    const innermost = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
    const target = (innermost.length > 0 ? innermost : all)[${index}];
    if (!target) return null;
    scrollIntoViewIfNeeded(target);
    const r = target.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`;
  return pollForBox(browser, expr, `text=${String(selectorOrText)}`, timeoutMs);
}

export async function rightClick(browser, selectorOrText, opts = {}) {
  const box = await locateTargetBox(browser, selectorOrText, opts);
  await clickBox(browser, box, { button: "right" });
}

export async function shiftClick(browser, selectorOrText, opts = {}) {
  const box = await locateTargetBox(browser, selectorOrText, opts);
  await clickBox(browser, box, { button: "left", modifiers: 8 });
}

export async function fillField(
  browser,
  selectorOrPlaceholder,
  value,
  { clear = true, isPlaceholder = false, timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  if (isPlaceholder) {
    await clickByPlaceholder(browser, selectorOrPlaceholder, { timeoutMs });
  } else {
    await waitForVisible(browser, selectorOrPlaceholder, { timeoutMs });
    const alreadyFocused = await browser.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selectorOrPlaceholder)});
      return Boolean(el && document.activeElement === el);
    })()`);
    if (!alreadyFocused) {
      await browser.click(selectorOrPlaceholder, { timeoutMs });
      await browser.eval(`document.querySelector(${JSON.stringify(selectorOrPlaceholder)})?.focus()`);
    }
  }
  if (clear) {
    await pressShortcut(browser, "Meta+a");
    await pressShortcut(browser, "Backspace");
  }
  if (String(value).length > 0) {
    await browser.send("Input.insertText", { text: String(value) });
  }
}

export async function getStyleProp(browser, selector, prop) {
  return browser.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    return window.getComputedStyle(el)[${JSON.stringify(prop)}] ?? null;
  })()`);
}

export async function setFileInput(browser, fileInputSelector, filePaths, { timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}) {
  await browser.waitForSelector(fileInputSelector, { timeoutMs, visible: false });
  const doc = await browser.send("DOM.getDocument", { depth: -1 });
  const res = await browser.send("DOM.querySelector", {
    nodeId: doc.root.nodeId,
    selector: fileInputSelector,
  });
  if (!res.nodeId) {
    throw new Error(`setFileInput: element not found for selector "${fileInputSelector}"`);
  }
  const files = Array.isArray(filePaths) ? filePaths : [filePaths];
  await browser.send("DOM.setFileInputFiles", {
    nodeId: res.nodeId,
    files,
  });
}

export async function mockTauriPluginDialogs(browser, { openResult = null, saveResult = null } = {}) {
  await browser.eval(`(() => {
    const orig = window.__TAURI_INTERNALS__?.invoke;
    if (!orig) throw new Error("__TAURI_INTERNALS__.invoke missing");
    if (!window.__E2E_ORIG_INVOKE__) window.__E2E_ORIG_INVOKE__ = orig;
    window.__TAURI_INTERNALS__.invoke = async (cmd, args, opts) => {
      if (cmd === "plugin:dialog|open") return ${JSON.stringify(openResult)};
      if (cmd === "plugin:dialog|save") return ${JSON.stringify(saveResult)};
      return window.__E2E_ORIG_INVOKE__(cmd, args, opts);
    };
  })()`);
}

export async function focusEditor(
  browser,
  { position = "end", selector = ".ProseMirror, [contenteditable='true']", timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  await browser.waitForFunction(
    `(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      return Boolean(findActiveEditor(${JSON.stringify(selector)}));
    })()`,
    { timeoutMs, intervalMs: 40 }
  );
  const box = await pollForBox(
    browser,
    `(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      const ed = findActiveEditor(${JSON.stringify(selector)});
      if (!ed) return null;
      const pos = ${JSON.stringify(position)};
      const blocks = Array.from(ed.children).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const target = blocks.length > 0 ? (pos === "start" ? blocks[0] : blocks[blocks.length - 1]) : ed;
      const r0 = target.getBoundingClientRect();
      if (r0.top < 0 || r0.bottom > window.innerHeight) {
        target.scrollIntoView({ block: "center", inline: "center" });
      }
      const r = target.getBoundingClientRect();
      return {
        x: pos === "start" ? r.left + 8 : Math.min(r.right - 8, r.left + Math.max(20, r.width * 0.8)),
        y: r.top + Math.min(r.height / 2, 16),
        w: r.width,
        h: r.height,
      };
    })()`,
    `active editor (${selector})`,
    timeoutMs
  );
  await clickBox(browser, box);
  await browser.eval(`(() => {
    ${ACTIVE_EDITOR_HELPER_JS}
    const ed = findActiveEditor(${JSON.stringify(selector)});
    if (!ed) return;
    ed.focus();
    const pos = ${JSON.stringify(position)};
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    if (nodes.length > 0) {
      const targetNode = pos === "start" ? nodes[0] : nodes[nodes.length - 1];
      const offset = pos === "start" ? 0 : targetNode.textContent.length;
      range.setStart(targetNode, offset);
      range.collapse(true);
    } else {
      range.selectNodeContents(ed);
      range.collapse(pos === "start");
    }
    sel.removeAllRanges();
    sel.addRange(range);
  })()`);
}

export async function typeInEditor(browser, text, { charByChar = false, delayMs = 10 } = {}) {
  const str = String(text);
  if (!charByChar) {
    await browser.send("Input.insertText", { text: str });
    return;
  }
  for (const ch of str) {
    if (ch === "\n") {
      await pressShortcut(browser, "Enter");
    } else {
      await browser.send("Input.insertText", { text: ch });
    }
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

export async function triggerSlashCommand(
  browser,
  commandQuery,
  expectedLabel,
  { pressEnterOnEmptyLine = true, timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  await focusEditor(browser, { position: "end", timeoutMs });
  if (pressEnterOnEmptyLine) {
    const lastIsEmpty = await browser.eval(`(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      const ed = findActiveEditor('.ProseMirror');
      const last = ed?.lastElementChild;
      return Boolean(last && (last.innerText || "").trim() === "");
    })()`);
    if (!lastIsEmpty) {
      await pressShortcut(browser, "Enter");
    }
  }
  await pressShortcut(browser, "/");
  await waitForVisible(browser, '[role="listbox"][aria-label="斜杠插入块命令菜单"]', { timeoutMs });
  if (commandQuery) {
    await typeInEditor(browser, commandQuery, { charByChar: true, delayMs: 8 });
  }
  await waitForText(browser, expectedLabel, {
    rootSelector: '[role="listbox"][aria-label="斜杠插入块命令菜单"]',
    timeoutMs,
  });
  await pressShortcut(browser, "Enter");
}

export async function triggerWikiLink(
  browser,
  triggerText,
  query,
  expectedLabel,
  { timeoutMs = DEFAULT_UI_TIMEOUT_MS } = {}
) {
  await typeInEditor(browser, triggerText + (query || ""), { charByChar: true, delayMs: 12 });
  if (expectedLabel) {
    await waitForText(browser, expectedLabel, {
      rootSelector: '[role="listbox"][aria-label="引用页面、内容块或日期"]',
      timeoutMs,
    });
    await pressShortcut(browser, "Enter");
  }
}

export async function selectEditorText(browser, targetSubstring) {
  const coords = await browser.eval(`(() => {
    ${ACTIVE_EDITOR_HELPER_JS}
    const ed = findActiveEditor('.ProseMirror, [contenteditable="true"]');
    if (!ed) return null;
    const needle = ${JSON.stringify(String(targetSubstring))};
    const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = (node.textContent || "").indexOf(needle);
      if (idx !== -1) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        const parentEl = node.parentElement;
        parentEl?.scrollIntoView({ block: "center", inline: "center" });
        const rect = range.getBoundingClientRect();
        return {
          startX: rect.left + 1,
          endX: Math.max(rect.left + 2, rect.right - 1),
          y: rect.top + rect.height / 2,
          len: needle.length,
        };
      }
    }
    return null;
  })()`);
  if (!coords) {
    throw new Error(`selectEditorText: substring not found in editor: "${targetSubstring}"`);
  }
  // Click at startX to focus ProseMirror at exact position, then select via range or Shift+ArrowRight
  await clickBox(browser, { x: coords.startX, y: coords.y });
  if (coords.len <= 40) {
    await browser.eval(`(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      const ed = findActiveEditor('.ProseMirror, [contenteditable="true"]');
      if (!ed) return;
      const needle = ${JSON.stringify(String(targetSubstring))};
      const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const idx = (node.textContent || "").indexOf(needle);
        if (idx !== -1) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.collapse(true);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          break;
        }
      }
    })()`);
    for (let i = 0; i < coords.len; i++) {
      await pressShortcut(browser, "Shift+ArrowRight");
    }
  } else {
    await browser.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: coords.startX,
      y: coords.y,
      button: "left",
      clickCount: 1,
    });
    await browser.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: coords.endX,
      y: coords.y,
      buttons: 1,
    });
    await browser.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: coords.endX,
      y: coords.y,
      button: "left",
      clickCount: 1,
    });
  }
  await new Promise((r) => setTimeout(r, 150));
}

export async function getEditorText(browser) {
  return (
    (await browser.eval(`(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      return findActiveEditor('.ProseMirror, [contenteditable="true"]')?.innerText ?? "";
    })()`)) || ""
  );
}

export async function getEditorHtml(browser) {
  return (
    (await browser.eval(`(() => {
      ${ACTIVE_EDITOR_HELPER_JS}
      return findActiveEditor('.ProseMirror, [contenteditable="true"]')?.innerHTML ?? "";
    })()`)) || ""
  );
}

export async function waitForPersisted(
  harness,
  checkFn,
  { timeoutMs = DEFAULT_PERSIST_TIMEOUT_MS, intervalMs = 80 } = {}
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await checkFn(harness);
      if (result) return result;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  if (lastError) {
    throw new Error(`waitForPersisted timed out (${timeoutMs}ms): ${lastError.message}`);
  }
  throw new Error(`waitForPersisted timed out (${timeoutMs}ms) waiting for SQLite state`);
}

export async function createIsolatedDocViaUi(
  session,
  title,
  { timeoutMs = DEFAULT_PERSIST_TIMEOUT_MS } = {}
) {
  const { browser, harness } = session;
  const activeTitleSelectorExpr = `(() => {
    const els = Array.from(document.querySelectorAll('input[id^="doc-title-"]')).filter((el) => !el.closest('[inert], [aria-hidden="true"]'));
    return els.length > 0 ? els[els.length - 1] : null;
  })()`;
  const prevTitle = await browser.eval(`(${activeTitleSelectorExpr})?.value ?? null`);
  const prevId = await browser.eval(`(${activeTitleSelectorExpr})?.id ?? null`);

  await clickByAriaLabel(browser, "新建文档 (⌘N)", { timeoutMs: 2500 });
  await browser.waitForFunction(
    `(() => {
      const el = ${activeTitleSelectorExpr};
      if (!el || !el.isConnected) return false;
      if (el.closest('[inert], [aria-hidden="true"]')) return false;
      if (el.id === ${JSON.stringify(prevId)} && el.value === ${JSON.stringify(prevTitle)}) return false;
      const animHost = el.closest('main > div.relative.flex-1');
      if (animHost && animHost.children.length > 1) return false;
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || Number.parseFloat(st.opacity || "1") < 0.9) return false;
      const r0 = el.getBoundingClientRect();
      if (r0.width <= 0 || r0.height <= 0) return false;
      if (r0.top < 0 || r0.bottom > window.innerHeight || r0.left < 0 || r0.right > window.innerWidth) {
        el.scrollIntoView({ block: "center", inline: "center" });
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit && (hit === el || el.contains(hit)));
    })()`,
    { timeoutMs: 4000, intervalMs: 40 }
  );

  const inputId = await browser.eval(`(${activeTitleSelectorExpr})?.id || ""`);
  assert.ok(inputId.startsWith("doc-title-"), `Expected active doc title input, got "${inputId}"`);
  const docId = inputId.slice("doc-title-".length);
  await fillField(browser, `#${inputId}`, title, { clear: true, timeoutMs: 2500 });
  const actualVal = await browser.eval(`document.querySelector('#${inputId}')?.value || ""`);
  if (actualVal !== title) {
    await new Promise((r) => setTimeout(r, 100));
    await fillField(browser, `#${inputId}`, title, { clear: true, timeoutMs: 2500 });
  }

  await waitForPersisted(
    harness,
    async (h) => {
      const tree = await h.invoke("get_workspace_tree", {});
      return tree.blocks.find((b) => b.id === docId && b.content?.title === title) || null;
    },
    { timeoutMs }
  );

  return { docId, inputId, title };
}

export async function openAllDocs(browser, { timeoutMs = 2000 } = {}) {
  await clickByText(browser, "All Docs", { rootSelector: "aside", selector: "button", timeoutMs });
}

export async function openTrash(browser, { timeoutMs = 2000 } = {}) {
  await clickByText(browser, "Trash", { rootSelector: "aside", selector: "button", timeoutMs });
}

export function createTempDir(prefix = "xt-e2e-upload-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function removeTempDir(dirPath) {
  if (!dirPath) return;
  await fsp.rm(dirPath, { recursive: true, force: true }).catch(() => {});
}
