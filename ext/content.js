const TARGET_URL_PREFIX = "https://www.linkedin.com/mynetwork/invite-connect/connections/";
const ROOT_ID = "linkedin-sort-bridge-root";
const STYLE_ID = "linkedin-sort-bridge-style";

const appState = {
  bridge: {
    connected: false,
    keptKeys: new Set(),
    removedKeys: new Set(),
    lastError: null,
    pendingCount: 0,
  },
  sessionProcessed: new Set(),
  currentConnection: null,
  busy: false,
  statusMessage: "",
  refreshTimerId: null,
  domObserver: null,
  renderScheduled: false,
  diagnostics: {
    profileAnchorCount: 0,
    cardCount: 0,
  },
};

if (location.href.startsWith(TARGET_URL_PREFIX)) {
  install();
}

async function install() {
  ensureStyles();
  ensureRoot();
  bindKeyboardShortcuts();
  startDomObserver();
  await syncBridgeState();
  schedulePeriodicRefresh();
  refreshCurrentConnection();
  render();
}

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) {
    return;
  }

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    #${ROOT_ID} {
      position: fixed;
      right: 24px;
      bottom: 24px;
      width: 340px;
      z-index: 2147483647;
      border-radius: 18px;
      border: 1px solid rgba(14, 118, 168, 0.25);
      background:
        linear-gradient(145deg, rgba(255, 255, 255, 0.98), rgba(247, 251, 254, 0.96)),
        #ffffff;
      box-shadow: 0 16px 48px rgba(23, 43, 77, 0.18);
      color: #142230;
      font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      backdrop-filter: blur(14px);
    }

    #${ROOT_ID} .ls-card {
      padding: 16px;
    }

    #${ROOT_ID} .ls-eyebrow {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 10px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #4e657a;
    }

    #${ROOT_ID} .ls-status {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    #${ROOT_ID} .ls-status::before {
      content: "";
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #d14343;
    }

    #${ROOT_ID}[data-connected="true"] .ls-status::before {
      background: #2f9e44;
    }

    #${ROOT_ID} .ls-name {
      margin: 0;
      font-size: 20px;
      line-height: 1.2;
      font-weight: 700;
      color: #102030;
    }

    #${ROOT_ID} .ls-company {
      margin-top: 6px;
      font-size: 14px;
      color: #365065;
    }

    #${ROOT_ID} .ls-link {
      display: inline-block;
      margin-top: 10px;
      color: #0a66c2;
      text-decoration: none;
      font-weight: 600;
    }

    #${ROOT_ID} .ls-link:hover {
      text-decoration: underline;
    }

    #${ROOT_ID} .ls-help {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 14px;
    }

    #${ROOT_ID} .ls-key {
      border-radius: 12px;
      background: #edf4fa;
      padding: 10px 12px;
      font-size: 12px;
      color: #385167;
    }

    #${ROOT_ID} .ls-key strong {
      display: block;
      margin-bottom: 2px;
      color: #102030;
      font-size: 13px;
    }

    #${ROOT_ID} .ls-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 14px;
      font-size: 12px;
      color: #5c7287;
    }

    #${ROOT_ID} .ls-footer button {
      border: 0;
      border-radius: 999px;
      background: #0a66c2;
      color: #ffffff;
      padding: 8px 12px;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }

    #${ROOT_ID} .ls-footer button:hover {
      background: #084f98;
    }

    #${ROOT_ID} .ls-muted {
      color: #5c7287;
    }

    #${ROOT_ID} .ls-error {
      margin-top: 10px;
      color: #9f2d2d;
      font-size: 12px;
    }
  `;

  document.documentElement.appendChild(style);
}

function ensureRoot() {
  let root = document.getElementById(ROOT_ID);

  if (!root) {
    root = document.createElement("div");
    root.id = ROOT_ID;
    document.body.appendChild(root);
  }

  root.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }

    if (target.dataset.action === "reconnect") {
      void forceReconnect();
    }
  });
}

function bindKeyboardShortcuts() {
  document.addEventListener(
    "keydown",
    (event) => {
      if (!location.href.startsWith(TARGET_URL_PREFIX)) {
        return;
      }

      if (event.defaultPrevented || shouldIgnoreKeyboardEvent(event)) {
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        void keepCurrentConnection();
        return;
      }

      if (event.key === "ArrowLeft") {
        event.preventDefault();
        void removeCurrentConnection();
      }
    },
    true,
  );
}

function shouldIgnoreKeyboardEvent(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return true;
  }

  const activeElement = document.activeElement;

  if (!activeElement) {
    return false;
  }

  if (activeElement instanceof HTMLInputElement || activeElement instanceof HTMLTextAreaElement || activeElement instanceof HTMLSelectElement) {
    return true;
  }

  return activeElement.isContentEditable;
}

function startDomObserver() {
  if (appState.domObserver) {
    return;
  }

  const observer = new MutationObserver(() => {
    scheduleRefresh();
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "aria-hidden"],
  });

  appState.domObserver = observer;
}

function schedulePeriodicRefresh() {
  if (appState.refreshTimerId) {
    clearInterval(appState.refreshTimerId);
  }

  appState.refreshTimerId = setInterval(() => {
    void syncBridgeState().then(() => {
      scheduleRefresh();
    });
  }, 5000);
}

function scheduleRefresh() {
  if (appState.renderScheduled) {
    return;
  }

  appState.renderScheduled = true;
  requestAnimationFrame(() => {
    appState.renderScheduled = false;
    refreshCurrentConnection();
    render();
  });
}

async function syncBridgeState() {
  try {
    const response = await chrome.runtime.sendMessage({ type: "getState" });

    if (response?.ok && response.state) {
      applyBridgeState(response.state);
      return;
    }

    appState.bridge.lastError = response?.error || "Unable to read bridge state.";
  } catch (error) {
    appState.bridge.connected = false;
    appState.bridge.lastError = error instanceof Error ? error.message : "Unable to read bridge state.";
  }
}

function applyBridgeState(state) {
  appState.bridge.connected = Boolean(state.connected);
  appState.bridge.keptKeys = new Set(Array.isArray(state.keptKeys) ? state.keptKeys : []);
  appState.bridge.removedKeys = new Set(Array.isArray(state.removedKeys) ? state.removedKeys : []);
  appState.bridge.lastError = state.lastError || null;
  appState.bridge.pendingCount = Number(state.pendingCount || 0);
}

async function forceReconnect() {
  appState.statusMessage = "Reconnecting bridge...";
  render();

  try {
    const response = await chrome.runtime.sendMessage({ type: "forceReconnect" });
    if (response?.state) {
      applyBridgeState(response.state);
    }
  } catch (error) {
    appState.bridge.lastError = error instanceof Error ? error.message : "Reconnect failed.";
  }

  render();
}

function refreshCurrentConnection() {
  const nextConnection = getAvailableConnections()[0] ?? null;
  appState.currentConnection = nextConnection;
}

function getAvailableConnections() {
  const cards = collectConnectionCards();
  const connections = [];

  for (const card of cards) {
    const connection = extractConnection(card);

    if (!connection) {
      continue;
    }

    if (appState.bridge.keptKeys.has(connection.key)) {
      continue;
    }

    if (appState.bridge.removedKeys.has(connection.key)) {
      continue;
    }

    if (appState.sessionProcessed.has(connection.key)) {
      continue;
    }

    connections.push(connection);
  }

  return connections;
}

function collectConnectionCards() {
  const candidates = [];
  const seen = new Set();
  const anchorSeen = new Set();
  const main = document.querySelector("main") || document.body;
  const selectors = [
    ".mn-connection-card",
    "li.artdeco-list__item",
    "li.discover-person-card",
    "div.artdeco-card",
    ".discover-entity-type-card",
    ".mn-pymk-list__card",
  ];

  for (const selector of selectors) {
    for (const element of main.querySelectorAll(selector)) {
      if (!(element instanceof HTMLElement)) {
        continue;
      }

      const card = resolveCard(element);
      if (!card || seen.has(card)) {
        continue;
      }

      if (!isLikelyConnectionCard(card)) {
        continue;
      }

      seen.add(card);
      candidates.push(card);
    }
  }

  for (const anchor of main.querySelectorAll('a[href*="/in/"]')) {
    if (!(anchor instanceof HTMLAnchorElement)) {
      continue;
    }

    const normalizedHref = normalizeProfileUrl(anchor.href);
    if (normalizedHref) {
      anchorSeen.add(normalizedHref);
    }

    const card = resolveCard(anchor);
    if (!card || seen.has(card)) {
      continue;
    }

    if (!isLikelyConnectionCard(card)) {
      continue;
    }

    seen.add(card);
    candidates.push(card);
  }

  const visibleCandidates = candidates.filter(isVisible);
  appState.diagnostics.profileAnchorCount = anchorSeen.size;
  appState.diagnostics.cardCount = visibleCandidates.length;
  return visibleCandidates;
}

function resolveCard(element) {
  const explicitMatch =
    element.closest(".mn-connection-card") ||
    element.closest(".discover-person-card") ||
    element.closest(".discover-entity-type-card") ||
    element.closest(".artdeco-card");

  if (explicitMatch) {
    return explicitMatch;
  }

  let current = element;

  for (let depth = 0; current && depth < 8; depth += 1) {
    if (!(current instanceof HTMLElement)) {
      break;
    }

    if (looksLikeConnectionCard(current)) {
      return current;
    }

    current = current.parentElement;
  }

  return element.closest("li") || element.closest("section") || null;
}

function isLikelyConnectionCard(element) {
  const profileAnchor = element.querySelector('a[href*="/in/"]');
  if (!profileAnchor) {
    return false;
  }

  if (findMenuTrigger(element) || findMessageButton(element)) {
    return true;
  }

  const lines = getMeaningfulLines(element);
  return lines.length >= 2;
}

function looksLikeConnectionCard(element) {
  const profileUrls = [...element.querySelectorAll('a[href*="/in/"]')]
    .map((anchor) => normalizeProfileUrl(anchor.href))
    .filter(Boolean);
  const uniqueProfileUrls = new Set(profileUrls);

  if (!uniqueProfileUrls.size || uniqueProfileUrls.size > 1) {
    return false;
  }

  const lines = getMeaningfulLines(element);
  if (!lines.length) {
    return false;
  }

  return Boolean(findMenuTrigger(element) || findMessageButton(element) || lines.length >= 2);
}

function isVisible(element) {
  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") {
    return false;
  }

  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function extractConnection(card) {
  const anchor = findProfileAnchor(card);
  const name = normalizeText(findPrimaryText(card));

  if (!anchor || !name) {
    return null;
  }

  const occupation = normalizeText(findOccupationText(card));
  const company = normalizeText(extractCompanyFromOccupation(occupation) || occupation);
  const profileUrl = normalizeProfileUrl(anchor.href);
  const key = profileUrl || [name, company || occupation].filter(Boolean).join("::").toLowerCase();

  if (!key) {
    return null;
  }

  return {
    key,
    name,
    company,
    occupation,
    profileUrl,
    pageUrl: location.href,
    source: "linkedin-sort-extension",
    capturedAt: new Date().toISOString(),
    element: card,
  };
}

function findProfileAnchor(card) {
  return card.querySelector('a[href*="/in/"]');
}

function findMessageButton(card) {
  return (
    findInteractiveByText(card, /^Message$/i) ||
    card.querySelector('a[aria-label="Message"], a[aria-label^="Message"]')
  );
}

function findPrimaryText(card) {
  const anchor = findProfileAnchor(card);
  const selectors = [
    ".mn-connection-card__name",
    "[data-anonymize='person-name']",
    ".discover-person-card__name",
    ".artdeco-entity-lockup__title",
    ".mn-person-info__name",
    ".t-16.t-black.t-bold",
    "span[dir='ltr']",
  ];

  for (const selector of selectors) {
    const element = card.querySelector(selector);
    const text = normalizeText(element?.textContent || "");
    if (text) {
      return text;
    }
  }

  const labelled = normalizeText(anchor?.ariaLabel || "");
  if (labelled) {
    return labelled.replace(/\s+profile$/i, "");
  }

  const lines = getMeaningfulLines(card);
  if (lines.length) {
    return lines[0];
  }

  return normalizeText(anchor?.textContent || "");
}

function findOccupationText(card) {
  const selectors = [
    ".mn-connection-card__occupation",
    "[data-anonymize='headline']",
    ".discover-person-card__headline",
    ".t-14.t-black--light",
    ".t-14",
  ];

  for (const selector of selectors) {
    const element = card.querySelector(selector);
    const text = normalizeText(element?.textContent || "");
    if (text) {
      return text;
    }
  }

  const lines = card.innerText
    .split("\n")
    .map((line) => normalizeText(line))
    .filter(Boolean);

  const name = normalizeText(findPrimaryText(card));
  const excluded = new Set([
    name,
    ...GENERIC_UI_LINES,
  ]);

  return lines.find((line) => !excluded.has(line) && line !== name) || "";
}

function extractCompanyFromOccupation(occupation) {
  const match = occupation.match(/\b(?:at|@)\s+(.+)$/i);
  if (match?.[1]) {
    return match[1].trim();
  }

  return "";
}

async function keepCurrentConnection() {
  const connection = appState.currentConnection;

  if (!connection || appState.busy) {
    return;
  }

  appState.busy = true;
  appState.statusMessage = `Keeping ${connection.name}...`;
  render();

  try {
    const response = await chrome.runtime.sendMessage({
      type: "queueKeep",
      connection: serializeConnection(connection),
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Unable to queue keep action.");
    }

    appState.sessionProcessed.add(connection.key);
    if (response.state) {
      applyBridgeState(response.state);
    }
    appState.statusMessage = `${connection.name} queued to keep.`;
  } catch (error) {
    appState.statusMessage = error instanceof Error ? error.message : "Keep action failed.";
  } finally {
    appState.busy = false;
    refreshCurrentConnection();
    render();
  }
}

async function removeCurrentConnection() {
  const connection = appState.currentConnection;

  if (!connection || appState.busy) {
    return;
  }

  appState.busy = true;
  appState.statusMessage = `Removing ${connection.name}...`;
  render();

  try {
    await removeConnectionFromLinkedIn(connection);

    const response = await chrome.runtime.sendMessage({
      type: "queueRemove",
      connection: serializeConnection(connection),
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Unable to queue remove action.");
    }

    appState.sessionProcessed.add(connection.key);
    if (response.state) {
      applyBridgeState(response.state);
    }
    appState.statusMessage = `${connection.name} removed.`;
  } catch (error) {
    appState.statusMessage = error instanceof Error ? error.message : "Remove action failed.";
  } finally {
    appState.busy = false;
    refreshCurrentConnection();
    render();
  }
}

async function removeConnectionFromLinkedIn(connection) {
  const trigger = findMenuTrigger(connection.element);
  if (!trigger) {
    throw new Error("Unable to find the connection action menu.");
  }

  trigger.click();

  const removeButton = await waitForElement(() => findButtonByText(document, /^Remove connection$/i), 4000);
  removeButton.click();

  const confirmButton = await waitForOptionalElement(findRemoveConfirmButton, 1500);
  if (confirmButton) {
    confirmButton.click();
  }

  await waitForOptionalCondition(() => hasConnectionBeenRemoved(connection), 5000);
}

function findMenuTrigger(card) {
  const buttons = card.querySelectorAll("button, [role='button']");

  for (const button of buttons) {
    const ariaLabel = normalizeText(button.getAttribute("aria-label") || "");
    const text = normalizeText(button.textContent || "");

    if (
      /more actions/i.test(ariaLabel) ||
      /show more actions/i.test(ariaLabel) ||
      /action menu/i.test(ariaLabel) ||
      /^more$/i.test(text)
    ) {
      return button;
    }
  }

  const selectors = [
    ".mn-connection-card__dropdown-trigger",
    ".artdeco-dropdown__trigger",
  ];

  for (const selector of selectors) {
    const trigger = card.querySelector(selector);
    if (trigger instanceof HTMLElement) {
      return trigger;
    }
  }

  return null;
}

function findRemoveConfirmButton() {
  const dialog = document.querySelector('[role="dialog"], .artdeco-modal');
  if (!dialog) {
    return null;
  }

  const primary = dialog.querySelector('[data-test-dialog-primary-btn]');
  if (primary instanceof HTMLElement && /^Remove$/i.test(normalizeText(primary.textContent || ""))) {
    return primary;
  }

  return findInteractiveByText(dialog, /^Remove$/i);
}

function findButtonByText(root, matcher) {
  return findInteractiveByText(root, matcher);
}

function findInteractiveByText(root, matcher) {
  const candidates = root.querySelectorAll('button, a, [role="menuitem"], [role="button"]');

  for (const element of candidates) {
    const text = normalizeText(element.textContent || "");
    if (matcher.test(text) && isVisible(element)) {
      return element;
    }
  }

  return null;
}

function getMeaningfulLines(element) {
  const text = element.innerText || "";
  if (!text) {
    return [];
  }

  return text
    .split("\n")
    .map((line) => normalizeText(line))
    .filter((line) => line && !GENERIC_UI_LINES.has(line));
}

function waitForElement(getter, timeoutMs) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();

    const tick = () => {
      const element = getter();
      if (element) {
        resolve(element);
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        reject(new Error("Timed out waiting for LinkedIn UI."));
        return;
      }

      setTimeout(tick, 100);
    };

    tick();
  });
}

function waitForOptionalElement(getter, timeoutMs) {
  return new Promise((resolve) => {
    const startedAt = Date.now();

    const tick = () => {
      const element = getter();
      if (element) {
        resolve(element);
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        resolve(null);
        return;
      }

      setTimeout(tick, 100);
    };

    tick();
  });
}

function waitForCondition(check, timeoutMs) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();

    const tick = () => {
      if (check()) {
        resolve();
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        reject(new Error("Timed out waiting for LinkedIn UI to settle."));
        return;
      }

      setTimeout(tick, 100);
    };

    tick();
  });
}

function waitForOptionalCondition(check, timeoutMs) {
  return new Promise((resolve) => {
    const startedAt = Date.now();

    const tick = () => {
      if (check()) {
        resolve(true);
        return;
      }

      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false);
        return;
      }

      setTimeout(tick, 100);
    };

    tick();
  });
}

function hasConnectionBeenRemoved(connection) {
  if (!document.contains(connection.element)) {
    return true;
  }

  if (!isVisible(connection.element)) {
    return true;
  }

  const currentConnection = extractConnection(connection.element);
  if (!currentConnection) {
    return true;
  }

  return currentConnection.key !== connection.key;
}

function serializeConnection(connection) {
  return {
    key: connection.key,
    name: connection.name,
    company: connection.company,
    occupation: connection.occupation,
    profileUrl: connection.profileUrl,
    pageUrl: connection.pageUrl,
    source: connection.source,
    capturedAt: connection.capturedAt,
  };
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

function render() {
  const root = document.getElementById(ROOT_ID);
  if (!root) {
    return;
  }

  const connection = appState.currentConnection;
  const connected = String(appState.bridge.connected);
  root.dataset.connected = connected;

  if (!connection) {
    root.innerHTML = `
      <div class="ls-card">
        <div class="ls-eyebrow">
          <span>LinkedIn Sort</span>
          <span class="ls-status">${appState.bridge.connected ? "Bridge online" : "Bridge offline"}</span>
        </div>
        <h2 class="ls-name">No unsorted connection is visible.</h2>
        <div class="ls-company ls-muted">Scroll the connections list or wait for LinkedIn to load more cards.</div>
        <div class="ls-muted">Detected ${appState.diagnostics.cardCount} candidate cards from ${appState.diagnostics.profileAnchorCount} visible profiles.</div>
        <div class="ls-footer">
          <span>${formatFooterStatus()}</span>
          <button type="button" data-action="reconnect">Reconnect</button>
        </div>
        ${appState.bridge.lastError ? `<div class="ls-error">${escapeHtml(appState.bridge.lastError)}</div>` : ""}
      </div>
    `;
    return;
  }

  const companyText = connection.company || connection.occupation || "Workplace unavailable";
  const profileLink = connection.profileUrl
    ? `<a class="ls-link" href="${escapeAttribute(connection.profileUrl)}" target="_blank" rel="noreferrer">Open profile</a>`
    : "";

  root.innerHTML = `
    <div class="ls-card">
      <div class="ls-eyebrow">
        <span>LinkedIn Sort</span>
        <span class="ls-status">${appState.bridge.connected ? "Bridge online" : "Bridge offline"}</span>
      </div>
      <h2 class="ls-name">${escapeHtml(connection.name)}</h2>
      <div class="ls-company">${escapeHtml(companyText)}</div>
      ${profileLink}
      <div class="ls-help">
        <div class="ls-key">
          <strong>Left Arrow</strong>
          Remove connection
        </div>
        <div class="ls-key">
          <strong>Right Arrow</strong>
          Keep connection
        </div>
      </div>
      <div class="ls-footer">
        <span>${formatFooterStatus()}</span>
        <button type="button" data-action="reconnect">Reconnect</button>
      </div>
      ${appState.statusMessage ? `<div class="ls-muted">${escapeHtml(appState.statusMessage)}</div>` : ""}
      ${appState.bridge.lastError ? `<div class="ls-error">${escapeHtml(appState.bridge.lastError)}</div>` : ""}
    </div>
  `;
}

function formatFooterStatus() {
  const parts = [];

  if (appState.busy) {
    parts.push("Working...");
  } else if (appState.bridge.pendingCount > 0) {
    parts.push(`${appState.bridge.pendingCount} pending`);
  } else {
    parts.push("Ready");
  }

  if (appState.bridge.keptKeys.size || appState.bridge.removedKeys.size) {
    parts.push(`${appState.bridge.keptKeys.size} kept`);
    parts.push(`${appState.bridge.removedKeys.size} removed`);
  }

  return parts.join(" • ");
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

const GENERIC_UI_LINES = new Set([
  "Message",
  "Follow",
  "Connect",
  "Pending",
  "Remove connection",
  "More actions",
  "Manage invitation",
  "Ignore",
  "Accept",
  "Dismiss",
]);
