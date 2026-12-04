(() => {
  const cfg = window.__E2E_TAURI_CONFIG__ || {};
  const bridgeUrl = cfg.bridgeUrl || "";
  const windowLabel = cfg.windowLabel || "main";

  let nextCallbackId = 1;
  const callbacks = new Map();
  const listenersByEvent = new Map();

  function transformCallback(callback, once = false) {
    const id = nextCallbackId++;
    callbacks.set(id, (data) => {
      if (once) {
        callbacks.delete(id);
      }
      if (typeof callback === "function") {
        callback(data);
      }
    });
    return id;
  }

  function unregisterCallback(id) {
    callbacks.delete(id);
  }

  function runCallback(id, data) {
    const cb = callbacks.get(id);
    if (typeof cb === "function") {
      cb(data);
    }
  }

  function convertFileSrc(filePath, protocol = "asset") {
    return `${protocol}://localhost/${encodeURIComponent(String(filePath ?? ""))}`;
  }

  function unregisterListener(event, eventId) {
    const bucket = listenersByEvent.get(event);
    if (bucket) {
      bucket.delete(eventId);
      if (bucket.size === 0) {
        listenersByEvent.delete(event);
      }
    }
    unregisterCallback(eventId);
  }

  function dispatchEventLocally(eventName, payload) {
    const bucket = listenersByEvent.get(eventName);
    if (!bucket || bucket.size === 0) return;
    const entries = Array.from(bucket.entries());
    for (const [eventId, entry] of entries) {
      runCallback(entry.handlerId, {
        event: eventName,
        id: eventId,
        payload,
      });
    }
  }

  async function invoke(cmd, args = {}, _options) {
    if (cmd === "plugin:event|listen") {
      const eventName = args?.event;
      const handlerId = Number(args?.handler);
      if (eventName && Number.isFinite(handlerId)) {
        let bucket = listenersByEvent.get(eventName);
        if (!bucket) {
          bucket = new Map();
          listenersByEvent.set(eventName, bucket);
        }
        bucket.set(handlerId, {
          event: eventName,
          handlerId,
          target: args?.target ?? { kind: "Any" },
        });
      }
      return handlerId;
    }

    if (cmd === "plugin:event|unlisten") {
      unregisterListener(args?.event, Number(args?.eventId));
      return null;
    }

    if (cmd === "plugin:event|emit" || cmd === "plugin:event|emit_to") {
      if (args?.event) {
        dispatchEventLocally(args.event, args.payload);
      }
      return null;
    }

    if (cmd === "plugin:window|get_all_windows") {
      return [windowLabel];
    }

    if (cmd === "plugin:window|scale_factor") {
      return 1;
    }

    if (
      cmd === "plugin:window|is_focused" ||
      cmd === "plugin:window|is_visible" ||
      cmd === "plugin:window|is_decorated" ||
      cmd === "plugin:window|is_resizable"
    ) {
      return true;
    }

    if (
      cmd === "plugin:window|is_maximized" ||
      cmd === "plugin:window|is_minimized" ||
      cmd === "plugin:window|is_fullscreen"
    ) {
      return false;
    }

    if (cmd.startsWith("plugin:")) {
      return null;
    }

    if (!bridgeUrl) {
      throw new Error(`E2E bridgeUrl is not configured for IPC command: ${cmd}`);
    }

    const res = await fetch(`${bridgeUrl}/__e2e_invoke/${encodeURIComponent(cmd)}`, {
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
      throw new Error(`IPC ${cmd} failed (${res.status}): ${detail}`);
    }

    return parsed;
  }

  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener,
  };
  window.__TAURI_INTERNALS__ = {
    callbacks,
    transformCallback,
    unregisterCallback,
    runCallback,
    convertFileSrc,
    invoke,
    metadata: {
      currentWindow: { label: windowLabel },
      currentWebview: { windowLabel, label: windowLabel },
    },
    plugins: {
      path: {
        sep: "/",
        delimiter: ":",
      },
    },
  };

  window.__E2E_SSE_STATE__ = -1;
  if (bridgeUrl && typeof EventSource !== "undefined") {
    const es = new EventSource(`${bridgeUrl}/__e2e_events`);
    window.__E2E_SSE_STATE__ = es.readyState;
    es.onopen = () => {
      window.__E2E_SSE_STATE__ = es.readyState;
    };
    es.onerror = () => {
      window.__E2E_SSE_STATE__ = es.readyState;
    };
    es.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg && typeof msg.event === "string") {
          dispatchEventLocally(msg.event, msg.payload);
        }
      } catch {
        // Ignore malformed SSE payload
      }
    };
  }

  window.__E2E_BRIDGE_READY__ = true;
})();
