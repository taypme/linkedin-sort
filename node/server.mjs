import { createServer } from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const jsonDir = path.join(repoRoot, "json");
const keptPath = path.join(jsonDir, "kept-connections.json");
const removedPath = path.join(jsonDir, "removed-connections.json");
const port = Number(process.env.PORT || 17335);

const state = {
  keptByKey: new Map(),
  removedByKey: new Map(),
};

const httpServer = createServer(async (request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, port }));
    return;
  }

  if (request.url === "/state") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(buildStatePayload(), null, 2));
    return;
  }

  response.writeHead(404, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: "Not found" }));
});

const wsServer = new WebSocketServer({ server: httpServer });

await ensureJsonFiles();
await loadState();

wsServer.on("connection", (socket) => {
  socket.send(JSON.stringify(buildStatePayload()));

  socket.on("message", async (rawMessage) => {
    let message;

    try {
      message = JSON.parse(rawMessage.toString("utf8"));
    } catch {
      sendError(socket, null, "Invalid JSON message.");
      return;
    }

    try {
      await handleMessage(socket, message);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unexpected server error.";
      sendError(socket, message?.requestId ?? null, detail);
    }
  });
});

httpServer.listen(port, "127.0.0.1", () => {
  console.log(`LinkedIn sort bridge listening on ws://127.0.0.1:${port}`);
  console.log(`State files: ${keptPath} ${removedPath}`);
});

async function handleMessage(socket, message) {
  switch (message?.type) {
    case "hello":
    case "get_state":
    case "ping":
      socket.send(JSON.stringify(buildStatePayload()));
      return;
    case "keep":
      await upsertRecord("keep", message);
      socket.send(JSON.stringify({ type: "ack", requestId: message.requestId ?? null }));
      broadcastState();
      return;
    case "remove":
      await upsertRecord("remove", message);
      socket.send(JSON.stringify({ type: "ack", requestId: message.requestId ?? null }));
      broadcastState();
      return;
    default:
      sendError(socket, message?.requestId ?? null, `Unsupported message type: ${String(message?.type)}`);
  }
}

async function upsertRecord(kind, message) {
  const record = normalizeRecord(message?.connection);
  const now = new Date().toISOString();

  if (kind === "keep") {
    state.keptByKey.set(record.key, {
      ...record,
      keptAt: now,
    });
    state.removedByKey.delete(record.key);
    await persistState();
    return;
  }

  state.removedByKey.set(record.key, {
    ...record,
    removedAt: now,
  });
  state.keptByKey.delete(record.key);
  await persistState();
}

function normalizeRecord(record) {
  if (!record || typeof record !== "object") {
    throw new Error("Missing connection payload.");
  }

  const normalized = {
    key: normalizeKey(record.key, record.profileUrl, record.name, record.company, record.occupation),
    name: normalizeText(record.name),
    company: normalizeText(record.company),
    occupation: normalizeText(record.occupation),
    profileUrl: normalizeProfileUrl(record.profileUrl),
    pageUrl: normalizeText(record.pageUrl),
    source: normalizeText(record.source) || "linkedin-sort-extension",
    capturedAt: normalizeText(record.capturedAt) || new Date().toISOString(),
    keptAt: normalizeText(record.keptAt),
    removedAt: normalizeText(record.removedAt),
  };

  if (!normalized.name) {
    throw new Error("Connection name is required.");
  }

  return normalized;
}

function normalizeKey(explicitKey, profileUrl, name, company, occupation) {
  const normalizedProfileUrl = normalizeProfileUrl(profileUrl);

  if (explicitKey && String(explicitKey).trim()) {
    return String(explicitKey).trim();
  }

  if (normalizedProfileUrl) {
    return normalizedProfileUrl;
  }

  const parts = [name, company, occupation]
    .map((value) => normalizeText(value).toLowerCase())
    .filter(Boolean);

  if (!parts.length) {
    throw new Error("Unable to derive a stable connection key.");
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
    let pathname = url.pathname.replace(/\/+$/, "");
    if (!pathname) {
      pathname = "/";
    }
    return `${url.origin}${pathname}`;
  } catch {
    return text.replace(/[?#].*$/, "").replace(/\/+$/, "");
  }
}

function normalizeText(value) {
  if (typeof value !== "string") {
    return "";
  }

  return value.replace(/\s+/g, " ").trim();
}

function buildStatePayload() {
  return {
    type: "state",
    keptKeys: [...state.keptByKey.keys()],
    removedKeys: [...state.removedByKey.keys()],
    kept: [...state.keptByKey.values()],
    removed: [...state.removedByKey.values()],
    updatedAt: new Date().toISOString(),
  };
}

function broadcastState() {
  const payload = JSON.stringify(buildStatePayload());

  for (const socket of wsServer.clients) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    }
  }
}

function sendError(socket, requestId, detail) {
  socket.send(
    JSON.stringify({
      type: "error",
      requestId,
      detail,
    }),
  );
}

async function ensureJsonFiles() {
  await fs.mkdir(jsonDir, { recursive: true });
  await ensureJsonFile(keptPath);
  await ensureJsonFile(removedPath);
}

async function ensureJsonFile(filePath) {
  try {
    await fs.access(filePath);
  } catch {
    await writeJson(filePath, []);
  }
}

async function loadState() {
  const kept = await readJsonArray(keptPath);
  const removed = await readJsonArray(removedPath);
  const normalizedKept = kept.map((record) => normalizeRecord(record));
  const normalizedRemoved = removed.map((record) => normalizeRecord(record));

  state.keptByKey = new Map(normalizedKept.map((record) => [record.key, record]));
  state.removedByKey = new Map(normalizedRemoved.map((record) => [record.key, record]));
}

async function persistState() {
  await Promise.all([
    writeJson(keptPath, [...state.keptByKey.values()]),
    writeJson(removedPath, [...state.removedByKey.values()]),
  ]);
}

async function readJsonArray(filePath) {
  const raw = await fs.readFile(filePath, "utf8");
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed)) {
    throw new Error(`${filePath} must contain a JSON array.`);
  }

  return parsed;
}

async function writeJson(filePath, value) {
  const tempPath = `${filePath}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await fs.rename(tempPath, filePath);
}
