const BRIDGE_URL = "ws://127.0.0.1:17335";
const OUTBOX_STORAGE_KEY = "linkedinSortBridgeOutbox";
const RECONNECT_DELAY_MS = 3000;
const HEARTBEAT_MS = 20000;

const bridgeState = {
  connected: false,
  lastError: "Bridge not connected yet.",
  keptKeys: [],
  removedKeys: [],
  updatedAt: null,
};

let bootPromise = null;
let socket = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let outbox = [];
let inflightActionId = null;

bootstrap();

chrome.runtime.onInstalled.addListener(() => {
  bootstrap();
});

chrome.runtime.onStartup.addListener(() => {
  bootstrap();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  void handleRuntimeMessage(message)
    .then(sendResponse)
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : "Unexpected extension error.",
        state: getPublicState(),
      });
    });

  return true;
});

async function handleRuntimeMessage(message) {
  await bootstrap();

  switch (message?.type) {
    case "getState":
      ensureSocket();
      return { ok: true, state: getPublicState() };
    case "queueKeep":
      return queueAction("keep", message.connection);
    case "queueRemove":
      return queueAction("remove", message.connection);
    case "forceReconnect":
      reconnectNow();
      return { ok: true, state: getPublicState() };
    default:
      return { ok: false, error: `Unknown message type: ${String(message?.type)}`, state: getPublicState() };
  }
}

function bootstrap() {
  if (!bootPromise) {
    bootPromise = (async () => {
      const stored = await chrome.storage.local.get({ [OUTBOX_STORAGE_KEY]: [] });
      outbox = Array.isArray(stored[OUTBOX_STORAGE_KEY]) ? stored[OUTBOX_STORAGE_KEY] : [];
      ensureSocket();
    })();
  }

  return bootPromise;
}

function ensureSocket() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  socket = new WebSocket(BRIDGE_URL);

  socket.addEventListener("open", () => {
    bridgeState.connected = true;
    bridgeState.lastError = null;
    sendJson({ type: "hello" });
    startHeartbeat();
    flushQueue();
  });

  socket.addEventListener("message", (event) => {
    handleBridgeMessage(event.data);
  });

  socket.addEventListener("close", () => {
    bridgeState.connected = false;
    stopHeartbeat();
    socket = null;
    inflightActionId = null;
    scheduleReconnect();
  });

  socket.addEventListener("error", () => {
    bridgeState.connected = false;
    bridgeState.lastError = `Unable to connect to ${BRIDGE_URL}`;
  });
}

function reconnectNow() {
  if (socket) {
    socket.close();
  } else {
    ensureSocket();
  }
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureSocket();
  }, RECONNECT_DELAY_MS);
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    sendJson({ type: "ping" });
  }, HEARTBEAT_MS);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function handleBridgeMessage(raw) {
  let message;

  try {
    message = JSON.parse(raw);
  } catch {
    bridgeState.lastError = "Bridge sent invalid JSON.";
    return;
  }

  if (message.type === "state") {
    bridgeState.connected = true;
    bridgeState.keptKeys = Array.isArray(message.keptKeys) ? message.keptKeys : [];
    bridgeState.removedKeys = Array.isArray(message.removedKeys) ? message.removedKeys : [];
    bridgeState.updatedAt = message.updatedAt ?? new Date().toISOString();
    bridgeState.lastError = null;
    return;
  }

  if (message.type === "ack") {
    acknowledgeAction(message.requestId);
    return;
  }

  if (message.type === "error") {
    bridgeState.lastError = message.detail || "Bridge returned an error.";
    if (message.requestId && message.requestId === inflightActionId) {
      outbox.shift();
      inflightActionId = null;
      void persistOutbox().then(() => {
        flushQueue();
      });
    }
    return;
  }
}

async function queueAction(type, connection) {
  const normalized = normalizeConnection(connection);
  const action = {
    requestId: crypto.randomUUID(),
    type,
    connection: normalized,
  };

  if (bridgeState[type === "keep" ? "keptKeys" : "removedKeys"].includes(normalized.key)) {
    return { ok: true, queued: false, state: getPublicState() };
  }

  if (outbox.some((entry) => entry.type === type && entry.connection?.key === normalized.key)) {
    return { ok: true, queued: false, state: getPublicState() };
  }

  outbox.push(action);
  await persistOutbox();
  flushQueue();
  return { ok: true, queued: true, state: getPublicState() };
}

function normalizeConnection(connection) {
  if (!connection || typeof connection !== "object") {
    throw new Error("Missing connection payload.");
  }

  const normalized = {
    key: normalizeText(connection.key) || normalizeProfileUrl(connection.profileUrl) || buildFallbackKey(connection),
    name: normalizeText(connection.name),
    company: normalizeText(connection.company),
    occupation: normalizeText(connection.occupation),
    profileUrl: normalizeProfileUrl(connection.profileUrl),
    pageUrl: normalizeText(connection.pageUrl),
    source: normalizeText(connection.source) || "linkedin-sort-extension",
    capturedAt: normalizeText(connection.capturedAt) || new Date().toISOString(),
  };

  if (!normalized.name) {
    throw new Error("Connection name is required.");
  }

  return normalized;
}

function buildFallbackKey(connection) {
  const parts = [connection.name, connection.company, connection.occupation]
    .map((value) => normalizeText(value).toLowerCase())
    .filter(Boolean);

  if (!parts.length) {
    throw new Error("Unable to derive a stable key for this connection.");
  }

  return parts.join("::");
}

function normalizeProfileUrl(value) {
  const text = normalizeText(value);
  if (!text) {
    return "";
  }

  try {
    const url = new URL(text, "https://www.linkedin.com");
    url.hash = "";
    url.search = "";
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return text.replace(/[?#].*$/, "").replace(/\/+$/, "");
  }
}

function normalizeText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

async function persistOutbox() {
  await chrome.storage.local.set({ [OUTBOX_STORAGE_KEY]: outbox });
}

function flushQueue() {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    ensureSocket();
    return;
  }

  if (inflightActionId || !outbox.length) {
    return;
  }

  const nextAction = outbox[0];
  inflightActionId = nextAction.requestId;
  sendJson(nextAction);
}

async function acknowledgeAction(requestId) {
  if (!requestId || requestId !== inflightActionId) {
    return;
  }

  outbox.shift();
  inflightActionId = null;
  await persistOutbox();
  flushQueue();
}

function sendJson(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    return false;
  }

  socket.send(JSON.stringify(message));
  return true;
}

function getPublicState() {
  return {
    connected: bridgeState.connected,
    lastError: bridgeState.lastError,
    keptKeys: bridgeState.keptKeys,
    removedKeys: bridgeState.removedKeys,
    updatedAt: bridgeState.updatedAt,
    pendingCount: outbox.length,
  };
}
