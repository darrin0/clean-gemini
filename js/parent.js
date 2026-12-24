// ============================================================================
// Clean AI (Clean Studio) — PIN-Locked Parent Dashboard & Audit Log Module
// Zero innerHTML, in-memory-only session token, tamper-proof signed settings
// ============================================================================

const SIGNED_SETTINGS_KEY = "clean_gemini_signed_settings_v1";
const DEVICE_LABEL_KEY = "clean_gemini_device_label_v1";
const LOCAL_AUDIT_KEY = "clean_gemini_local_audit_v1";
const MAX_LOCAL_LOGS = 250;

let parentSessionToken = null;
let currentSettings = null;
let currentCategories = [];
let d1Enabled = false;
let currentLogs = [];
let callbacks = {
  getAppConfig: () => ({}),
  onSettingsSaved: () => {},
  onOpenModal: () => {},
};

const els = {
  parentLockBtn: document.getElementById("parentLockBtn"),
  parentModal: document.getElementById("parentModal"),
  parentModalCard: document.getElementById("parentModalCard"),
  closeParentModalBtn: document.getElementById("closeParentModalBtn"),
  parentModalSubtitle: document.getElementById("parentModalSubtitle"),
  parentLoginView: document.getElementById("parentLoginView"),
  parentDashboardView: document.getElementById("parentDashboardView"),
  pinSetupNotice: document.getElementById("pinSetupNotice"),
  parentPinForm: document.getElementById("parentPinForm"),
  parentPinInput: document.getElementById("parentPinInput"),
  pinError: document.getElementById("pinError"),
  unlockParentBtn: document.getElementById("unlockParentBtn"),

  tabBtns: Array.from(document.querySelectorAll(".tab-btn")),
  panelSafety: document.getElementById("panelSafety"),
  panelLimits: document.getElementById("panelLimits"),
  panelLogs: document.getElementById("panelLogs"),
  storageModeBanner: document.getElementById("storageModeBanner"),

  agePresetSelect: document.getElementById("agePresetSelect"),
  homeworkHelperToggle: document.getElementById("homeworkHelperToggle"),
  categoryList: document.getElementById("categoryList"),
  customWordInput: document.getElementById("customWordInput"),
  addCustomWordBtn: document.getElementById("addCustomWordBtn"),
  customWordsList: document.getElementById("customWordsList"),

  dailyLimitInput: document.getElementById("dailyLimitInput"),
  quietHoursToggle: document.getElementById("quietHoursToggle"),
  quietStartInput: document.getElementById("quietStartInput"),
  quietEndInput: document.getElementById("quietEndInput"),
  deviceLabelInput: document.getElementById("deviceLabelInput"),

  blockedOnlyFilter: document.getElementById("blockedOnlyFilter"),
  refreshLogsBtn: document.getElementById("refreshLogsBtn"),
  exportLogsBtn: document.getElementById("exportLogsBtn"),
  clearLogsBtn: document.getElementById("clearLogsBtn"),
  auditLogsList: document.getElementById("auditLogsList"),

  parentSaveStatus: document.getElementById("parentSaveStatus"),
  lockParentBtn: document.getElementById("lockParentBtn"),
  saveParentSettingsBtn: document.getElementById("saveParentSettingsBtn"),
};

// ============================================================================
// Public Helpers Shared with js/app.js
// ============================================================================

export function getSignedSettingsToken() {
  try {
    return localStorage.getItem(SIGNED_SETTINGS_KEY) || "";
  } catch {
    return "";
  }
}

export function getDeviceLabel() {
  try {
    return localStorage.getItem(DEVICE_LABEL_KEY) || "";
  } catch {
    return "";
  }
}

export function recordLocalAuditEntry(entry) {
  try {
    const existing = loadLocalAuditLogs();
    existing.unshift(entry);
    const trimmed = existing.slice(0, MAX_LOCAL_LOGS);
    localStorage.setItem(LOCAL_AUDIT_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

function loadLocalAuditLogs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_AUDIT_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function clearLocalAuditLogs() {
  try {
    localStorage.removeItem(LOCAL_AUDIT_KEY);
  } catch {
    // ignore
  }
}

// ============================================================================
// Modal Open / Close / Lock State
// ============================================================================

function openParentModal() {
  if (typeof callbacks.onOpenModal === "function") {
    callbacks.onOpenModal();
  }
  els.parentModal.classList.remove("hidden");
  els.pinError.classList.add("hidden");
  els.pinError.textContent = "";
  els.parentSaveStatus.textContent = "";

  const cfg = callbacks.getAppConfig();
  if (!cfg.parentPinConfigured) {
    els.pinSetupNotice.textContent =
      "Parent PIN is not set yet on Cloudflare. Add a PARENT_PIN secret in your Cloudflare Worker Settings (Variables and Secrets) to unlock Parent Controls.";
    els.pinSetupNotice.classList.remove("hidden");
  } else {
    els.pinSetupNotice.classList.add("hidden");
  }

  if (parentSessionToken) {
    showDashboardView();
  } else {
    showLoginView();
  }
}

function lockAndCloseModal() {
  parentSessionToken = null;
  els.parentPinInput.value = "";
  els.parentModal.classList.add("hidden");
  showLoginView();
}

function showLoginView() {
  els.parentModalCard.classList.add("is-login");
  els.parentModalSubtitle.textContent = "Enter your Parent PIN to manage safety rules and view chat logs.";
  els.parentLoginView.classList.remove("hidden");
  els.parentDashboardView.classList.add("hidden");
  setTimeout(() => els.parentPinInput.focus(), 30);
}

function showDashboardView() {
  els.parentModalCard.classList.remove("is-login");
  els.parentModalSubtitle.textContent = "Changes are signed and enforced server-side.";
  els.parentLoginView.classList.add("hidden");
  els.parentDashboardView.classList.remove("hidden");
}

function switchTab(tabName) {
  for (const btn of els.tabBtns) {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
  }
  els.panelSafety.classList.toggle("hidden", tabName !== "safety");
  els.panelLimits.classList.toggle("hidden", tabName !== "limits");
  els.panelLogs.classList.toggle("hidden", tabName !== "logs");

  if (tabName === "logs") {
    loadAndRenderLogs();
  }
}

// ============================================================================
// Render Parent Settings UI (Strictly DOM Nodes)
// ============================================================================

function renderCategories() {
  els.categoryList.replaceChildren();
  if (!currentSettings) return;

  for (const cat of currentCategories) {
    const item = document.createElement("div");
    item.className = `category-item${cat.locked ? " locked" : ""}`;

    const info = document.createElement("div");
    const nameRow = document.createElement("div");
    nameRow.className = "category-name";
    nameRow.textContent = cat.label;

    if (cat.locked) {
      const badge = document.createElement("span");
      badge.className = "locked-badge";
      badge.textContent = "Always On";
      nameRow.appendChild(badge);
    }

    const desc = document.createElement("div");
    desc.className = "category-desc";
    desc.textContent = cat.description;

    info.appendChild(nameRow);
    info.appendChild(desc);

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "toggle-checkbox";
    checkbox.checked = cat.locked ? true : Boolean(currentSettings.categories?.[cat.id]);
    checkbox.disabled = cat.locked;
    checkbox.setAttribute("aria-label", cat.label);

    if (!cat.locked) {
      checkbox.addEventListener("change", () => {
        currentSettings.categories[cat.id] = checkbox.checked;
      });
    }

    item.appendChild(info);
    item.appendChild(checkbox);
    els.categoryList.appendChild(item);
  }
}

function renderCustomWords() {
  els.customWordsList.replaceChildren();
  if (!currentSettings) return;

  const words = currentSettings.customBlockedWords || [];
  if (words.length === 0) {
    const empty = document.createElement("div");
    empty.className = "field-hint";
    empty.textContent = "No custom blocked words yet.";
    els.customWordsList.appendChild(empty);
    return;
  }

  for (const word of words) {
    const chip = document.createElement("span");
    chip.className = "word-chip";

    const label = document.createElement("span");
    label.textContent = word;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.textContent = "x";
    removeBtn.setAttribute("aria-label", `Remove ${word}`);
    removeBtn.addEventListener("click", () => {
      currentSettings.customBlockedWords = currentSettings.customBlockedWords.filter(
        (w) => w.toLowerCase() !== word.toLowerCase()
      );
      renderCustomWords();
    });

    chip.appendChild(label);
    chip.appendChild(removeBtn);
    els.customWordsList.appendChild(chip);
  }
}

function populateSettingsForm() {
  if (!currentSettings) return;

  els.agePresetSelect.value = currentSettings.agePreset;
  els.homeworkHelperToggle.checked = Boolean(currentSettings.homeworkHelperMode);
  els.dailyLimitInput.value = String(currentSettings.dailyMessageLimit ?? 40);
  els.quietHoursToggle.checked = Boolean(currentSettings.quietHoursEnabled);
  els.quietStartInput.value = currentSettings.quietStart || "20:30";
  els.quietEndInput.value = currentSettings.quietEnd || "07:00";
  els.deviceLabelInput.value = getDeviceLabel();

  if (d1Enabled) {
    els.storageModeBanner.textContent =
      "Cloudflare D1 Connected: Settings and chat audit logs sync centrally across all kids' devices.";
  } else {
    els.storageModeBanner.textContent =
      "Device-Signed Mode: Settings are cryptographically signed by your Worker for this device, and audit logs are stored locally here. Attach an optional Cloudflare D1 database (see README) to sync across multiple devices.";
  }

  renderCategories();
  renderCustomWords();
}

function addCustomWord() {
  if (!currentSettings) return;
  const raw = els.customWordInput.value.trim().replace(/\s+/g, " ");
  if (raw.length < 2) return;
  const exists = currentSettings.customBlockedWords.some(
    (w) => w.toLowerCase() === raw.toLowerCase()
  );
  if (!exists && currentSettings.customBlockedWords.length < 100) {
    currentSettings.customBlockedWords.push(raw.slice(0, 60));
    renderCustomWords();
  }
  els.customWordInput.value = "";
  els.customWordInput.focus();
}

// ============================================================================
// Parent API Calls (Login, Load/Save Settings, Logs)
// ============================================================================

async function handlePinSubmit(event) {
  event.preventDefault();
  const pin = els.parentPinInput.value.trim();
  if (!pin) return;

  els.unlockParentBtn.disabled = true;
  els.pinError.classList.add("hidden");

  try {
    const res = await fetch("/api/parent/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json();

    if (!res.ok) {
      els.pinError.textContent = data.error || "Incorrect PIN.";
      els.pinError.classList.remove("hidden");
      return;
    }

    parentSessionToken = data.token;
    els.parentPinInput.value = "";
    await loadSettingsFromServer();
    showDashboardView();
    switchTab("safety");
  } catch {
    els.pinError.textContent = "Could not connect to server. Please try again.";
    els.pinError.classList.remove("hidden");
  } finally {
    els.unlockParentBtn.disabled = false;
  }
}

async function loadSettingsFromServer() {
  const headers = {
    Authorization: `Bearer ${parentSessionToken}`,
  };
  const signedToken = getSignedSettingsToken();
  if (signedToken) {
    headers["X-Parent-Settings-Token"] = signedToken;
  }

  const res = await fetch("/api/parent/settings", { headers, cache: "no-store" });
  if (res.status === 401) {
    parentSessionToken = null;
    showLoginView();
    return;
  }
  if (!res.ok) return;

  const data = await res.json();
  currentSettings = data.settings;
  currentCategories = data.categories || [];
  d1Enabled = Boolean(data.d1Enabled);
  populateSettingsForm();
}

async function saveSettingsToServer() {
  if (!parentSessionToken || !currentSettings) return;

  currentSettings.agePreset = els.agePresetSelect.value;
  currentSettings.homeworkHelperMode = els.homeworkHelperToggle.checked;
  currentSettings.dailyMessageLimit = Number(els.dailyLimitInput.value || 0);
  currentSettings.quietHoursEnabled = els.quietHoursToggle.checked;
  currentSettings.quietStart = els.quietStartInput.value || "20:30";
  currentSettings.quietEnd = els.quietEndInput.value || "07:00";

  try {
    localStorage.setItem(DEVICE_LABEL_KEY, els.deviceLabelInput.value.trim().slice(0, 50));
  } catch {
    // ignore
  }

  els.saveParentSettingsBtn.disabled = true;
  els.parentSaveStatus.textContent = "Saving...";

  try {
    const res = await fetch("/api/parent/settings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${parentSessionToken}`,
      },
      body: JSON.stringify({ settings: currentSettings }),
    });

    if (res.status === 401) {
      parentSessionToken = null;
      showLoginView();
      return;
    }

    const data = await res.json();
    if (!res.ok) {
      els.parentSaveStatus.textContent = data.error || "Save failed.";
      return;
    }

    currentSettings = data.settings;
    if (data.settingsToken) {
      try {
        localStorage.setItem(SIGNED_SETTINGS_KEY, data.settingsToken);
      } catch {
        // ignore
      }
    }

    els.parentSaveStatus.textContent = "Settings saved & active!";
    populateSettingsForm();
    callbacks.onSettingsSaved();
  } catch {
    els.parentSaveStatus.textContent = "Network error saving settings.";
  } finally {
    els.saveParentSettingsBtn.disabled = false;
  }
}

// ============================================================================
// Audit Logs Viewer & Exporter
// ============================================================================

async function loadAndRenderLogs() {
  els.auditLogsList.replaceChildren();
  const loading = document.createElement("div");
  loading.className = "field-hint";
  loading.textContent = "Loading audit logs...";
  els.auditLogsList.appendChild(loading);

  const blockedOnly = els.blockedOnlyFilter.checked;
  let logs = [];

  if (d1Enabled && parentSessionToken) {
    try {
      const res = await fetch(`/api/parent/logs?blockedOnly=${blockedOnly ? "1" : "0"}&limit=150`, {
        headers: { Authorization: `Bearer ${parentSessionToken}` },
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        logs = Array.isArray(data.logs) ? data.logs : [];
      }
    } catch {
      logs = loadLocalAuditLogs();
    }
  } else {
    logs = loadLocalAuditLogs();
    if (blockedOnly) {
      logs = logs.filter((entry) => Number(entry.blocked) === 1);
    }
  }

  currentLogs = logs;
  renderAuditLogs(logs);
}

function renderAuditLogs(logs) {
  els.auditLogsList.replaceChildren();

  if (!logs || logs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "field-hint";
    empty.textContent = els.blockedOnlyFilter.checked
      ? "No blocked attempts recorded."
      : "No chat activity recorded yet.";
    els.auditLogsList.appendChild(empty);
    return;
  }

  for (const entry of logs) {
    const isBlocked = Number(entry.blocked) === 1;
    const card = document.createElement("div");
    card.className = `log-card${isBlocked ? " is-blocked" : ""}`;

    const meta = document.createElement("div");
    meta.className = "log-meta";

    const timeSpan = document.createElement("span");
    const ts = entry.created_at ? new Date(entry.created_at).toLocaleString() : "";
    const device = entry.device_label ? ` · ${entry.device_label}` : "";
    timeSpan.textContent = `${ts}${device}`;

    const badge = document.createElement("span");
    badge.className = `log-badge ${isBlocked ? "blocked" : "allowed"}`;
    badge.textContent = isBlocked
      ? `Blocked (${entry.block_category || "safety"})`
      : "Allowed";

    meta.appendChild(timeSpan);
    meta.appendChild(badge);
    card.appendChild(meta);

    const promptRow = document.createElement("div");
    promptRow.className = "log-field";
    const promptStrong = document.createElement("strong");
    promptStrong.textContent = "Child asked: ";
    promptRow.appendChild(promptStrong);
    promptRow.appendChild(document.createTextNode(String(entry.prompt_text || "")));
    card.appendChild(promptRow);

    if (entry.block_reason) {
      const reasonRow = document.createElement("div");
      reasonRow.className = "log-field";
      const reasonStrong = document.createElement("strong");
      reasonStrong.textContent = "Safety note: ";
      reasonRow.appendChild(reasonStrong);
      reasonRow.appendChild(document.createTextNode(String(entry.block_reason)));
      card.appendChild(reasonRow);
    }

    const respRow = document.createElement("div");
    respRow.className = "log-field";
    const respStrong = document.createElement("strong");
    respStrong.textContent = "Clean AI replied: ";
    respRow.appendChild(respStrong);
    respRow.appendChild(
      document.createTextNode(String(entry.response_text || "").slice(0, 280))
    );
    card.appendChild(respRow);

    els.auditLogsList.appendChild(card);
  }
}

function exportLogsAsText() {
  if (!currentLogs.length) return;
  const lines = currentLogs.map((e) => {
    const status = Number(e.blocked) === 1 ? `BLOCKED [${e.block_category}]` : "ALLOWED";
    return [
      `[${e.created_at}] ${status}${e.device_label ? ` (${e.device_label})` : ""}`,
      `Child: ${e.prompt_text}`,
      e.block_reason ? `Reason: ${e.block_reason}` : null,
      `Reply: ${e.response_text}`,
      "------------------------------------------------------------",
    ]
      .filter(Boolean)
      .join("\n");
  });

  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `clean-ai-audit-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function handleClearLogs() {
  if (!window.confirm("Clear all recorded chat audit logs?")) return;

  clearLocalAuditLogs();
  if (d1Enabled && parentSessionToken) {
    try {
      await fetch("/api/parent/logs", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${parentSessionToken}` },
      });
    } catch {
      // ignore
    }
  }
  await loadAndRenderLogs();
}

// ============================================================================
// Init
// ============================================================================

export function initParentControls(opts = {}) {
  callbacks = { ...callbacks, ...opts };

  els.parentLockBtn.addEventListener("click", openParentModal);
  els.closeParentModalBtn.addEventListener("click", lockAndCloseModal);
  els.lockParentBtn.addEventListener("click", lockAndCloseModal);

  els.parentModal.addEventListener("click", (event) => {
    if (event.target === els.parentModal) {
      lockAndCloseModal();
    }
  });

  els.parentPinForm.addEventListener("submit", handlePinSubmit);

  for (const btn of els.tabBtns) {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  }

  els.addCustomWordBtn.addEventListener("click", addCustomWord);
  els.customWordInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      addCustomWord();
    }
  });

  els.agePresetSelect.addEventListener("change", () => {
    if (!currentSettings) return;
    const val = els.agePresetSelect.value;
    if (val === "adult_clean") {
      els.homeworkHelperToggle.checked = false;
      els.dailyLimitInput.value = "0";
      const optionalIds = ["personal_info", "scary_horror", "dating_romance", "gambling_scams", "politics_mature_news"];
      for (const id of optionalIds) {
        if (currentSettings.categories) currentSettings.categories[id] = false;
      }
      renderCategories();
      els.parentSaveStatus.textContent = "Adult Clean defaults applied — click Save Settings to confirm.";
    }
  });

  els.saveParentSettingsBtn.addEventListener("click", saveSettingsToServer);
  els.blockedOnlyFilter.addEventListener("change", loadAndRenderLogs);
  els.refreshLogsBtn.addEventListener("click", loadAndRenderLogs);
  els.exportLogsBtn.addEventListener("click", exportLogsAsText);
  els.clearLogsBtn.addEventListener("click", handleClearLogs);
}
