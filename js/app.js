// ============================================================================
// Clean Gemini — Kid-Safe Text-Only Frontend Controller
// Strictly DOM-based text rendering (zero innerHTML, zero images, MutationObserver)
// ============================================================================

import { initParentControls, getSignedSettingsToken, getDeviceLabel, recordLocalAuditEntry } from "./parent.js";

const DAILY_COUNT_KEY = "clean_gemini_daily_count_v1";
const FORBIDDEN_TAGS = new Set([
  "IMG",
  "PICTURE",
  "SVG",
  "VIDEO",
  "AUDIO",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "CANVAS",
  "SOURCE",
]);

const state = {
  history: [], // [{ role: "user" | "model", text: string }]
  sending: false,
  config: {
    geminiConfigured: true,
    parentPinConfigured: false,
    d1Enabled: false,
    agePreset: "strict_under_10",
    dailyMessageLimit: 40,
    quietHoursEnabled: false,
    quietStart: "20:30",
    quietEnd: "07:00",
    homeworkHelperMode: true,
    activeSafetyRuleCount: 13,
  },
};

const els = {
  ageModeBadge: document.getElementById("ageModeBadge"),
  limitBadge: document.getElementById("limitBadge"),
  noticeBanner: document.getElementById("noticeBanner"),
  welcomePanel: document.getElementById("welcomePanel"),
  messagesList: document.getElementById("messagesList"),
  chatMain: document.getElementById("chatMain"),
  starterGrid: document.getElementById("starterGrid"),
  chatForm: document.getElementById("chatForm"),
  promptInput: document.getElementById("promptInput"),
  sendBtn: document.getElementById("sendBtn"),
  charCount: document.getElementById("charCount"),
  newChatBtn: document.getElementById("newChatBtn"),
  toast: document.getElementById("toast"),
};

let toastTimer = null;

function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, 4000);
}

// ============================================================================
// Failsafe Media-Blocker MutationObserver (DOM-level zero-image guarantee)
// ============================================================================

function installDomMediaBlocker() {
  const purgeNode = (node) => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    if (FORBIDDEN_TAGS.has(node.tagName)) {
      node.remove();
      return;
    }
    if (node.querySelectorAll) {
      const bad = node.querySelectorAll("img,picture,svg,video,audio,iframe,object,embed,canvas,source");
      bad.forEach((el) => el.remove());
    }
  };

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const added of m.addedNodes) {
        purgeNode(added);
      }
    }
  });

  observer.observe(document.documentElement, { childList: true, subtree: true });
}

// ============================================================================
// Daily Message Counter (local device counter)
// ============================================================================

function getTodayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getDailyMessageCount() {
  try {
    const raw = JSON.parse(localStorage.getItem(DAILY_COUNT_KEY) || "{}");
    if (raw.date === getTodayKey() && Number.isInteger(raw.count)) {
      return raw.count;
    }
  } catch {
    // ignore storage errors
  }
  return 0;
}

function incrementDailyMessageCount() {
  const next = getDailyMessageCount() + 1;
  try {
    localStorage.setItem(DAILY_COUNT_KEY, JSON.stringify({ date: getTodayKey(), count: next }));
  } catch {
    // ignore storage errors
  }
  return next;
}

function isLocallyInQuietHours() {
  if (!state.config.quietHoursEnabled) return false;
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  const toMin = (hhmm) => {
    const [h, m] = String(hhmm || "00:00").split(":").map(Number);
    return h * 60 + m;
  };
  const start = toMin(state.config.quietStart);
  const end = toMin(state.config.quietEnd);
  if (start === end) return false;
  return start < end ? mins >= start && mins < end : mins >= start || mins < end;
}

// ============================================================================
// Safe Plain-Text DOM Renderer (NEVER uses innerHTML)
// Supports paragraphs, bullet/numbered lists, **bold**, and `inline code`
// ============================================================================

function appendInlineFormatted(parent, text) {
  // Strip any leftover markdown image syntax just in case
  const safeText = String(text || "").replace(/!\[[^\]]*\]\([^)]*\)/g, "[image removed]");
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(safeText)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(document.createTextNode(safeText.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const code = document.createElement("code");
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < safeText.length) {
    parent.appendChild(document.createTextNode(safeText.slice(lastIndex)));
  }
}

function renderSafeFormattedText(container, rawText) {
  const lines = String(rawText || "").split("\n");
  let currentList = null;
  let currentListType = null;
  let paraBuffer = [];

  const flushPara = () => {
    if (paraBuffer.length === 0) return;
    const p = document.createElement("p");
    appendInlineFormatted(p, paraBuffer.join(" "));
    container.appendChild(p);
    paraBuffer = [];
  };

  const flushList = () => {
    if (currentList) {
      container.appendChild(currentList);
      currentList = null;
      currentListType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushPara();
      flushList();
      continue;
    }

    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    const numMatch = /^\d+\.\s+(.+)$/.exec(line);

    if (bulletMatch) {
      flushPara();
      if (currentListType !== "ul") {
        flushList();
        currentList = document.createElement("ul");
        currentListType = "ul";
      }
      const li = document.createElement("li");
      appendInlineFormatted(li, bulletMatch[1]);
      currentList.appendChild(li);
    } else if (numMatch) {
      flushPara();
      if (currentListType !== "ol") {
        flushList();
        currentList = document.createElement("ol");
        currentListType = "ol";
      }
      const li = document.createElement("li");
      appendInlineFormatted(li, numMatch[1]);
      currentList.appendChild(li);
    } else {
      flushList();
      paraBuffer.push(line);
    }
  }

  flushPara();
  flushList();
}

function addMessageToUI({ role, text, blocked = false, badgeLabel = "" }) {
  els.welcomePanel.classList.add("hidden");
  els.messagesList.classList.remove("hidden");

  const row = document.createElement("div");
  row.className = `message-row ${role}${blocked ? " blocked" : ""}`;

  const sender = document.createElement("div");
  sender.className = "message-sender";
  sender.textContent = role === "user" ? "You" : blocked ? "Clean Gemini · Safety Shield" : "Clean Gemini";
  row.appendChild(sender);

  const bubble = document.createElement("div");
  bubble.className = "message-bubble";

  if (blocked && badgeLabel) {
    const tag = document.createElement("div");
    tag.className = "shield-tag";
    tag.textContent = `Blocked: ${badgeLabel}`;
    bubble.appendChild(tag);
  }

  if (role === "user") {
    const p = document.createElement("p");
    p.textContent = text;
    bubble.appendChild(p);
  } else {
    renderSafeFormattedText(bubble, text);
  }

  row.appendChild(bubble);
  els.messagesList.appendChild(row);
  els.chatMain.scrollTop = els.chatMain.scrollHeight;
  return row;
}

function addTypingIndicator() {
  const row = document.createElement("div");
  row.className = "message-row assistant";
  row.id = "typingRow";

  const sender = document.createElement("div");
  sender.className = "message-sender";
  sender.textContent = "Clean Gemini";
  row.appendChild(sender);

  const bubble = document.createElement("div");
  bubble.className = "message-bubble typing-bubble";
  bubble.textContent = "Thinking safely...";
  row.appendChild(bubble);

  els.messagesList.appendChild(row);
  els.chatMain.scrollTop = els.chatMain.scrollHeight;
  return row;
}

// ============================================================================
// Config Loading & UI Status Updates
// ============================================================================

function updateStatusUI() {
  els.ageModeBadge.textContent =
    state.config.agePreset === "tween_10_13" ? "Tweens Mode (10–13)" : "Strict Kids Mode (<10)";

  const limit = Number(state.config.dailyMessageLimit || 0);
  if (limit > 0) {
    const used = getDailyMessageCount();
    const remaining = Math.max(0, limit - used);
    els.limitBadge.textContent = `${remaining}/${limit} left today`;
    els.limitBadge.classList.remove("hidden");
  } else {
    els.limitBadge.classList.add("hidden");
  }

  // Banner checks
  if (!state.config.geminiConfigured) {
    els.noticeBanner.textContent =
      "Setup needed: A parent needs to add GEMINI_API_KEY in Cloudflare Worker Secrets before chatting.";
    els.noticeBanner.classList.remove("hidden");
  } else if (isLocallyInQuietHours()) {
    els.noticeBanner.textContent = `Quiet Hours active (${state.config.quietStart} to ${state.config.quietEnd}). Chat is paused until morning.`;
    els.noticeBanner.classList.remove("hidden");
  } else if (limit > 0 && getDailyMessageCount() >= limit) {
    els.noticeBanner.textContent = `Daily chat limit reached (${limit} messages today). Great job learning — come back tomorrow!`;
    els.noticeBanner.classList.remove("hidden");
  } else {
    els.noticeBanner.classList.add("hidden");
  }
}

export async function refreshAppConfig() {
  try {
    const token = getSignedSettingsToken();
    const headers = token ? { "X-Parent-Settings-Token": token } : {};
    const res = await fetch("/api/config", { headers, cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      state.config = { ...state.config, ...data };
      updateStatusUI();
    }
  } catch {
    // Keep defaults if offline
  }
}

// ============================================================================
// Send Chat Message
// ============================================================================

async function sendMessage(rawText) {
  const prompt = String(rawText || "").trim();
  if (!prompt || state.sending) return;

  const limit = Number(state.config.dailyMessageLimit || 0);
  if (limit > 0 && getDailyMessageCount() >= limit) {
    showToast(`You've reached your daily limit of ${limit} messages. Come back tomorrow!`);
    updateStatusUI();
    return;
  }

  if (isLocallyInQuietHours()) {
    showToast(`Quiet Hours are active (${state.config.quietStart}–${state.config.quietEnd}).`);
    updateStatusUI();
    return;
  }

  state.sending = true;
  els.sendBtn.disabled = true;
  els.promptInput.value = "";
  autoResizeTextarea();
  updateCharCount();

  addMessageToUI({ role: "user", text: prompt });
  const typingRow = addTypingIndicator();

  const now = new Date();
  const clientMinutesOfDay = now.getHours() * 60 + now.getMinutes();

  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: prompt,
        history: state.history.slice(-10),
        settingsToken: getSignedSettingsToken(),
        clientMinutesOfDay,
        deviceLabel: getDeviceLabel(),
      }),
    });

    typingRow.remove();
    const data = await res.json();

    if (!res.ok) {
      addMessageToUI({
        role: "assistant",
        text: data.error || "Something went wrong. Please try again.",
        blocked: true,
        badgeLabel: "Notice",
      });
      return;
    }

    const reply = data.reply || "I'm ready to help with another question!";
    const isBlocked = Boolean(data.blocked);

    addMessageToUI({
      role: "assistant",
      text: reply,
      blocked: isBlocked,
      badgeLabel: isBlocked ? data.categoryLabel || "Kid-Safe Filter" : "",
    });

    // Only append safe non-blocked turns to conversation context
    if (!isBlocked) {
      state.history.push({ role: "user", text: prompt });
      state.history.push({ role: "model", text: reply });
      if (state.history.length > 16) {
        state.history = state.history.slice(-16);
      }
      incrementDailyMessageCount();
    }

    // Record in local parent audit log (always available even without D1)
    recordLocalAuditEntry({
      id: data.auditId || `local-${Date.now()}`,
      created_at: new Date().toISOString(),
      device_label: getDeviceLabel(),
      prompt_text: prompt,
      response_text: reply,
      blocked: isBlocked ? 1 : 0,
      block_stage: data.blockStage || "",
      block_category: data.category || "",
      block_reason: isBlocked ? data.categoryLabel || data.category || "Blocked" : "",
      age_preset: state.config.agePreset,
    });

    updateStatusUI();
  } catch {
    typingRow.remove();
    addMessageToUI({
      role: "assistant",
      text: "Could not reach Clean Gemini right now. Please check your internet connection and try again.",
      blocked: true,
      badgeLabel: "Offline",
    });
  } finally {
    state.sending = false;
    els.sendBtn.disabled = false;
    els.promptInput.focus();
  }
}

// ============================================================================
// Input Guardrails: Block Image Paste & Drag-and-Drop
// ============================================================================

function autoResizeTextarea() {
  els.promptInput.style.height = "auto";
  els.promptInput.style.height = `${Math.min(els.promptInput.scrollHeight, 150)}px`;
}

function updateCharCount() {
  els.charCount.textContent = `${els.promptInput.value.length} / 1200`;
}

function installInputGuards() {
  // Block pasting images or files anywhere in the app
  document.addEventListener("paste", (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === "file" || item.type.startsWith("image/") || item.type.startsWith("video/")) {
        event.preventDefault();
        showToast("Clean Gemini is text-only — pasting images or files is blocked.");
        return;
      }
    }
  });

  // Block dragging/dropping images or files onto the window
  ["dragenter", "dragover", "drop"].forEach((evtName) => {
    window.addEventListener(evtName, (event) => {
      event.preventDefault();
      if (evtName === "drop") {
        showToast("Clean Gemini is text-only — dropping images or files is blocked.");
      }
    });
  });
}

// ============================================================================
// Bootstrap
// ============================================================================

function init() {
  installDomMediaBlocker();
  installInputGuards();

  // Register Service Worker for PWA & Layer-5 media blocking
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // Starter prompt buttons
  els.starterGrid.addEventListener("click", (event) => {
    const btn = event.target.closest(".starter-chip");
    if (!btn) return;
    const prompt = btn.getAttribute("data-prompt");
    if (prompt) sendMessage(prompt);
  });

  // Form submit
  els.chatForm.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage(els.promptInput.value);
  });

  // Enter to send, Shift+Enter for newline
  els.promptInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage(els.promptInput.value);
    }
  });

  els.promptInput.addEventListener("input", () => {
    autoResizeTextarea();
    updateCharCount();
  });

  // New Chat button
  els.newChatBtn.addEventListener("click", () => {
    state.history = [];
    els.messagesList.replaceChildren();
    els.messagesList.classList.add("hidden");
    els.welcomePanel.classList.remove("hidden");
    els.promptInput.focus();
  });

  // Initialize Parent Controls module
  initParentControls({
    getAppConfig: () => state.config,
    onSettingsSaved: () => refreshAppConfig(),
  });

  refreshAppConfig();
}

init();
