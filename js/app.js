// ============================================================================
// Clean AI (Clean Studio) — Kid-Safe Text-Only Frontend Controller
// Strictly DOM-based text rendering (zero innerHTML, zero images, MutationObserver)
// ============================================================================

import { initParentControls, getSignedSettingsToken, getDeviceLabel, recordLocalAuditEntry } from "./parent.js";

const DAILY_COUNT_KEY = "clean_gemini_daily_count_v1";
const STUDIO_DEVICE_KEY = "clean_studio_device_token_v1";
const SAVED_CHATS_KEY = "clean_ai_saved_chats_v1";
const MAX_SAVED_CHATS = 40;
const MAX_MESSAGES_PER_CHAT = 60;
const LOW_INQUIRY_THRESHOLD = 10;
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
  currentChatId: null,
  currentMessages: [], // [{ role: "user" | "assistant", text: string, blocked?: boolean, badgeLabel?: string }]
  history: [], // [{ role: "user" | "model", text: string }]
  sending: false,
  lowLimitToastShownForDate: "",
  outLimitToastShownForDate: "",
  config: {
    geminiConfigured: true,
    parentPinConfigured: false,
    d1Enabled: false,
    paired: false,
    childName: "",
    familyName: "",
    paused: false,
    aiEnabled: true,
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
  menuWrapper: document.getElementById("menuWrapper"),
  menuBtn: document.getElementById("menuBtn"),
  appMenu: document.getElementById("appMenu"),
  ageModeBadge: document.getElementById("ageModeBadge"),
  limitBadge: document.getElementById("limitBadge"),
  limitMenuRow: document.getElementById("limitMenuRow"),
  noticeBanner: document.getElementById("noticeBanner"),
  welcomePanel: document.getElementById("welcomePanel"),
  messagesList: document.getElementById("messagesList"),
  chatMain: document.getElementById("chatMain"),
  starterGrid: document.getElementById("starterGrid"),
  chatForm: document.getElementById("chatForm"),
  promptInput: document.getElementById("promptInput"),
  sendBtn: document.getElementById("sendBtn"),
  composerMeta: document.getElementById("composerMeta"),
  charCount: document.getElementById("charCount"),
  chatsBtn: document.getElementById("chatsBtn"),
  chatsDrawerBackdrop: document.getElementById("chatsDrawerBackdrop"),
  closeChatsDrawerBtn: document.getElementById("closeChatsDrawerBtn"),
  drawerNewChatBtn: document.getElementById("drawerNewChatBtn"),
  chatsSearchInput: document.getElementById("chatsSearchInput"),
  chatsList: document.getElementById("chatsList"),
  clearAllChatsBtn: document.getElementById("clearAllChatsBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  installAppBtn: document.getElementById("installAppBtn"),
  installBanner: document.getElementById("installBanner"),
  installBannerText: document.getElementById("installBannerText"),
  installBannerBtn: document.getElementById("installBannerBtn"),
  dismissInstallBannerBtn: document.getElementById("dismissInstallBannerBtn"),
  toast: document.getElementById("toast"),
  familyLinkBtn: document.getElementById("familyLinkBtn"),
  familyLinkMenuLabel: document.getElementById("familyLinkMenuLabel"),
  familyLinkMenuHint: document.getElementById("familyLinkMenuHint"),
  familyLinkModal: document.getElementById("familyLinkModal"),
  closeFamilyLinkBtn: document.getElementById("closeFamilyLinkBtn"),
  familyLinkPairView: document.getElementById("familyLinkPairView"),
  familyLinkLinkedView: document.getElementById("familyLinkLinkedView"),
  familyPairForm: document.getElementById("familyPairForm"),
  familyPairCodeInput: document.getElementById("familyPairCodeInput"),
  familyDeviceLabelInput: document.getElementById("familyDeviceLabelInput"),
  familyPairError: document.getElementById("familyPairError"),
  familyLinkedStatusText: document.getElementById("familyLinkedStatusText"),
  familyUnlinkForm: document.getElementById("familyUnlinkForm"),
  familyUnlinkPinInput: document.getElementById("familyUnlinkPinInput"),
  familyUnlinkError: document.getElementById("familyUnlinkError"),
};

function getStoredStudioDevice() {
  try {
    const raw = JSON.parse(localStorage.getItem(STUDIO_DEVICE_KEY) || "null");
    if (raw && typeof raw.token === "string" && raw.token) return raw;
  } catch {}
  return null;
}

function saveStoredStudioDevice(data) {
  try {
    if (!data) {
      localStorage.removeItem(STUDIO_DEVICE_KEY);
    } else {
      localStorage.setItem(STUDIO_DEVICE_KEY, JSON.stringify(data));
    }
  } catch {}
}

// ============================================================================
// Saved Chats History (localStorage, Gemini-style resume & search)
// ============================================================================

function loadSavedChats() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_CHATS_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((c) => c && typeof c.id === "string" && Array.isArray(c.messages));
  } catch {
    return [];
  }
}

function writeSavedChats(chats) {
  try {
    localStorage.setItem(SAVED_CHATS_KEY, JSON.stringify((chats || []).slice(0, MAX_SAVED_CHATS)));
  } catch {
    // If quota exceeded, trim older chats and retry once
    try {
      localStorage.setItem(SAVED_CHATS_KEY, JSON.stringify((chats || []).slice(0, 15)));
    } catch {}
  }
}

function deriveChatTitle(messages) {
  const firstUser = (messages || []).find((m) => m && m.role === "user" && m.text);
  const raw = String(firstUser ? firstUser.text : "New Chat").trim().replace(/\s+/g, " ");
  return raw.length > 56 ? `${raw.slice(0, 55)}…` : raw || "New Chat";
}

function persistCurrentChat() {
  if (!state.currentMessages.length) return;
  if (!state.currentChatId) {
    state.currentChatId = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }
  const nowIso = new Date().toISOString();
  const chats = loadSavedChats();
  const existing = chats.find((c) => c.id === state.currentChatId);
  const trimmedMessages = state.currentMessages.slice(-MAX_MESSAGES_PER_CHAT);
  const record = {
    id: state.currentChatId,
    title: deriveChatTitle(trimmedMessages),
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
    messages: trimmedMessages,
  };
  const next = [record, ...chats.filter((c) => c.id !== state.currentChatId)].slice(0, MAX_SAVED_CHATS);
  writeSavedChats(next);
}

function formatChatDate(isoStr) {
  try {
    const d = new Date(isoStr);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function closeChatsDrawer() {
  if (!els.chatsDrawerBackdrop) return;
  els.chatsDrawerBackdrop.classList.add("hidden");
  if (els.chatsBtn) els.chatsBtn.setAttribute("aria-expanded", "false");
}

function renderSavedChatsList() {
  if (!els.chatsList) return;
  const query = (els.chatsSearchInput?.value || "").trim().toLowerCase();
  const allChats = loadSavedChats();
  const filtered = query
    ? allChats.filter(
        (c) =>
          (c.title || "").toLowerCase().includes(query) ||
          (c.messages || []).some((m) => String(m.text || "").toLowerCase().includes(query))
      )
    : allChats;

  els.chatsList.replaceChildren();
  if (els.clearAllChatsBtn) {
    els.clearAllChatsBtn.classList.toggle("hidden", allChats.length === 0);
  }

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "chats-empty";
    empty.textContent = allChats.length === 0
      ? "No saved chats yet. Your conversations will appear here automatically."
      : "No saved chats match your search.";
    els.chatsList.appendChild(empty);
    return;
  }

  for (const chat of filtered) {
    const row = document.createElement("div");
    row.className = `chat-item-row${chat.id === state.currentChatId ? " is-active" : ""}`;

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "chat-item-open";
    const titleEl = document.createElement("div");
    titleEl.className = "chat-item-title";
    titleEl.textContent = chat.title || "Saved Chat";
    const metaEl = document.createElement("div");
    metaEl.className = "chat-item-meta";
    const turns = Math.max(1, Math.ceil((chat.messages || []).length / 2));
    metaEl.textContent = `${turns} ${turns === 1 ? "message" : "messages"} · ${formatChatDate(chat.updatedAt || chat.createdAt)}`;
    openBtn.append(titleEl, metaEl);
    openBtn.addEventListener("click", () => {
      openSavedChat(chat.id);
      closeChatsDrawer();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "chat-item-del";
    delBtn.textContent = "×";
    delBtn.setAttribute("aria-label", `Delete chat ${chat.title || ""}`);
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const remaining = loadSavedChats().filter((c) => c.id !== chat.id);
      writeSavedChats(remaining);
      if (state.currentChatId === chat.id) {
        startFreshChat();
      }
      renderSavedChatsList();
    });

    row.append(openBtn, delBtn);
    els.chatsList.appendChild(row);
  }
}

function openChatsDrawer() {
  closeAppMenu();
  if (!els.chatsDrawerBackdrop) return;
  if (els.chatsSearchInput) els.chatsSearchInput.value = "";
  renderSavedChatsList();
  els.chatsDrawerBackdrop.classList.remove("hidden");
  if (els.chatsBtn) els.chatsBtn.setAttribute("aria-expanded", "true");
}

function startFreshChat() {
  state.currentChatId = null;
  state.currentMessages = [];
  state.history = [];
  els.messagesList.replaceChildren();
  els.messagesList.classList.add("hidden");
  els.welcomePanel.classList.remove("hidden");
  els.chatMain.classList.add("is-empty");
  els.promptInput.value = "";
  resetTextareaSize();
  updateCharCount();
  if (!els.promptInput.disabled) {
    els.promptInput.focus();
  }
}

function openSavedChat(chatId) {
  const chats = loadSavedChats();
  const chat = chats.find((c) => c.id === chatId);
  if (!chat) return;

  state.currentChatId = chat.id;
  state.currentMessages = Array.isArray(chat.messages) ? chat.messages.slice() : [];
  state.history = [];

  els.messagesList.replaceChildren();
  if (state.currentMessages.length === 0) {
    startFreshChat();
    return;
  }

  for (let i = 0; i < state.currentMessages.length; i++) {
    const m = state.currentMessages[i];
    addMessageToUI({
      role: m.role === "user" ? "user" : "assistant",
      text: m.text || "",
      blocked: Boolean(m.blocked),
      badgeLabel: m.badgeLabel || "",
      skipRecord: true,
    });
    // Rebuild Gemini history from non-blocked turns
    if (m.role === "user") {
      const next = state.currentMessages[i + 1];
      if (next && next.role === "assistant" && !next.blocked) {
        state.history.push({ role: "user", text: m.text || "" });
        state.history.push({ role: "model", text: next.text || "" });
      }
    }
  }
  if (state.history.length > 16) {
    state.history = state.history.slice(-16);
  }
  els.chatMain.scrollTop = els.chatMain.scrollHeight;
  if (!els.promptInput.disabled) {
    els.promptInput.focus();
  }
}

let toastTimer = null;
let deferredInstallPrompt = window.__cleanInstallPrompt || null;
let onInstallPromptReady = null;

// Capture beforeinstallprompt immediately at module top-level AND from early install-hook.js
window.addEventListener("clean-install-ready", () => {
  if (window.__cleanInstallPrompt) {
    deferredInstallPrompt = window.__cleanInstallPrompt;
    if (typeof onInstallPromptReady === "function") {
      onInstallPromptReady();
    }
  }
});
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  window.__cleanInstallPrompt = event;
  if (typeof onInstallPromptReady === "function") {
    onInstallPromptReady();
  }
});

function showToast(message, durationMs = 4500) {
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.classList.add("hidden");
  }, durationMs);
}

// ============================================================================
// Header Dropdown Menu
// ============================================================================

export function closeAppMenu() {
  els.appMenu.classList.add("hidden");
  els.menuBtn.setAttribute("aria-expanded", "false");
}

function toggleAppMenu() {
  const isOpen = !els.appMenu.classList.contains("hidden");
  if (isOpen) {
    closeAppMenu();
  } else {
    els.appMenu.classList.remove("hidden");
    els.menuBtn.setAttribute("aria-expanded", "true");
  }
}

// ============================================================================
// Failsafe Media-Blocker MutationObserver (DOM-level zero-image guarantee)
// ============================================================================

const ALLOWED_BRAND_LOGO_SRCS = new Set([
  "/icons/logo-suite.png",
  "/icons/logo-ai.png",
  "/icons/logo-music.png",
  "/icons/logo-browser.png",
]);

function isAllowedBrandLogo(node) {
  return (
    node.tagName === "IMG" &&
    node.classList.contains("brand-logo") &&
    ALLOWED_BRAND_LOGO_SRCS.has(node.getAttribute("src") || "")
  );
}

function installDomMediaBlocker() {
  const purgeNode = (node) => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    if (FORBIDDEN_TAGS.has(node.tagName)) {
      if (!isAllowedBrandLogo(node)) {
        node.remove();
      }
      return;
    }
    if (node.querySelectorAll) {
      const bad = node.querySelectorAll("img,picture,svg,video,audio,iframe,object,embed,canvas,source");
      bad.forEach((el) => {
        if (!isAllowedBrandLogo(el)) el.remove();
      });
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
// Daily Inquiry Counter (local device counter)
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
// ============================================================================

function appendInlineFormatted(parent, text) {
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

function addMessageToUI({ role, text, blocked = false, badgeLabel = "", skipRecord = false }) {
  els.welcomePanel.classList.add("hidden");
  els.messagesList.classList.remove("hidden");
  els.chatMain.classList.remove("is-empty");

  const row = document.createElement("div");
  row.className = `message-row ${role}${blocked ? " blocked" : ""}`;

  const sender = document.createElement("div");
  sender.className = "message-sender";
  sender.textContent = role === "user" ? "You" : blocked ? "Clean AI · Safety Shield" : "Clean AI";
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
  if (!skipRecord) {
    state.currentMessages.push({
      role: role === "user" ? "user" : "assistant",
      text: String(text || ""),
      blocked: Boolean(blocked),
      badgeLabel: String(badgeLabel || ""),
    });
    persistCurrentChat();
  }
  els.chatMain.scrollTop = els.chatMain.scrollHeight;
  return row;
}

function addTypingIndicator() {
  const row = document.createElement("div");
  row.className = "message-row assistant";
  row.id = "typingRow";

  const sender = document.createElement("div");
  sender.className = "message-sender";
  sender.textContent = "Clean AI";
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
// Config Loading, Menu Status & Inquiry Threshold Notices
// ============================================================================

function updateStatusUI({ justIncremented = false } = {}) {
  // Update status inside Menu & tailor welcome heading for Adult Clean mode
  const isAdultClean = state.config.agePreset === "adult_clean" && !state.config.paired;
  els.ageModeBadge.textContent = isAdultClean
    ? "Adult Mode (Clean)"
    : state.config.agePreset === "teen_14_17"
      ? "Teens Mode (14–17)"
      : state.config.agePreset === "tween_10_13"
        ? "Tweens Mode (10–13)"
        : "Strict Kids Mode (<10)";

  const welcomeHeading = els.welcomePanel?.querySelector(".welcome-heading");
  const welcomeSubtitle = els.welcomePanel?.querySelector(".welcome-subtitle");
  if (welcomeHeading && welcomeSubtitle) {
    if (isAdultClean) {
      welcomeHeading.textContent = "Clean AI — Text-Only & Distraction-Free";
      welcomeSubtitle.textContent = "Ask anything for work, research, coding, parenting, or everyday life — zero images, always clean.";
    } else {
      welcomeHeading.textContent = "Hi there! What would you like to learn today?";
      welcomeSubtitle.textContent = "Ask about science, animals, space, math, coding, or let's write a fun story together.";
    }
  }

  const limit = Number(state.config.dailyMessageLimit || 0);
  const used = getDailyMessageCount();
  const remaining = limit > 0 ? Math.max(0, limit - used) : null;
  const today = getTodayKey();

  if (limit > 0) {
    els.limitBadge.textContent = `${remaining} / ${limit} left`;
    els.limitMenuRow.classList.remove("hidden");
  } else {
    els.limitBadge.textContent = "Unlimited";
    els.limitMenuRow.classList.remove("hidden");
  }

  const isOut = limit > 0 && remaining === 0;
  const isLow = limit > 0 && remaining > 0 && remaining <= LOW_INQUIRY_THRESHOLD;
  const isQuiet = isLocallyInQuietHours();
  const isPaused = Boolean(state.config.paused) || state.config.aiEnabled === false;

  // Update Family Link menu badge
  const storedDev = getStoredStudioDevice();
  if (els.familyLinkMenuLabel && els.familyLinkMenuHint) {
    if (state.config.paired && state.config.childName) {
      els.familyLinkMenuLabel.textContent = `Linked: ${state.config.childName}`;
      els.familyLinkMenuHint.textContent = "Active";
    } else if (storedDev?.childName) {
      els.familyLinkMenuLabel.textContent = `Linked: ${storedDev.childName}`;
      els.familyLinkMenuHint.textContent = "Syncing";
    } else {
      els.familyLinkMenuLabel.textContent = "Link Child Device";
      els.familyLinkMenuHint.textContent = "Family";
    }
  }

  // Disable input when paused, out of daily inquiries, or in quiet hours
  const shouldLockComposer = !state.config.geminiConfigured || isPaused || isOut || isQuiet;
  els.promptInput.disabled = shouldLockComposer;
  els.sendBtn.disabled = state.sending || shouldLockComposer;

  els.noticeBanner.classList.remove("is-limit-out");

  if (!state.config.geminiConfigured) {
    els.noticeBanner.textContent =
      "Setup needed: A parent needs to add GEMINI_API_KEY in Cloudflare Worker Secrets before chatting.";
    els.noticeBanner.classList.remove("hidden");
  } else if (isPaused) {
    els.noticeBanner.textContent = state.config.paused
      ? `Clean AI is paused by your parent in Clean Studio (${state.config.childName || "Family Profile"}).`
      : "Clean AI is currently turned off for this child profile in Clean Studio Parent Portal.";
    els.noticeBanner.classList.add("is-limit-out");
    els.noticeBanner.classList.remove("hidden");
  } else if (isQuiet) {
    els.noticeBanner.textContent = `Quiet Hours active (${state.config.quietStart} to ${state.config.quietEnd}). Chat is paused until morning.`;
    els.noticeBanner.classList.remove("hidden");
  } else if (isOut) {
    els.noticeBanner.textContent = `You're out of inquiries for today (${limit} of ${limit} used). Great job learning — come back tomorrow for more!`;
    els.noticeBanner.classList.add("is-limit-out");
    els.noticeBanner.classList.remove("hidden");
    if (justIncremented && state.outLimitToastShownForDate !== today) {
      state.outLimitToastShownForDate = today;
      showToast(`You're out of inquiries for today (${limit}/${limit} used). Come back tomorrow!`, 6000);
    }
  } else if (isLow) {
    const noun = remaining === 1 ? "inquiry" : "inquiries";
    els.noticeBanner.textContent = `Heads up! You only have ${remaining} ${noun} left for today.`;
    els.noticeBanner.classList.remove("hidden");
    if (justIncremented && remaining === LOW_INQUIRY_THRESHOLD && state.lowLimitToastShownForDate !== today) {
      state.lowLimitToastShownForDate = today;
      showToast(`Heads up! You've used ${used} of ${limit} inquiries — only ${LOW_INQUIRY_THRESHOLD} left today.`, 6000);
    }
  } else {
    els.noticeBanner.classList.add("hidden");
  }
}

function syncDailyMessageCount(serverUsed) {
  if (typeof serverUsed !== "number" || !Number.isFinite(serverUsed) || serverUsed < 0) return;
  const count = Math.round(serverUsed);
  try {
    localStorage.setItem(DAILY_COUNT_KEY, JSON.stringify({ date: getTodayKey(), count }));
  } catch {
    // ignore storage errors
  }
}

export async function refreshAppConfig() {
  try {
    const token = getSignedSettingsToken();
    const studioDev = getStoredStudioDevice();
    const headers = {};
    if (token) headers["X-Parent-Settings-Token"] = token;
    if (studioDev?.token) headers["X-Studio-Device-Token"] = studioDev.token;
    const tzOffset = new Date().getTimezoneOffset();
    const res = await fetch(`/api/config?tzOffset=${encodeURIComponent(tzOffset)}`, {
      headers,
      cache: "no-store",
    });
    if (res.ok) {
      const data = await res.json();
      if (data.studioRevoked && studioDev) {
        saveStoredStudioDevice(null);
        showToast("This device was unlinked from Clean Studio by a parent.");
      }
      state.config = { ...state.config, ...data };
      if (data.studioRevoked || data.linkRequired) {
        if (window.CleanStudioLinkGate && !new URLSearchParams(window.location.search).get("pair")) {
          window.CleanStudioLinkGate.lock(
            data.studioRevoked
              ? "This device was unlinked by a parent. Enter a new 6-digit pairing code (or sign in as a parent) to continue."
              : ""
          );
        }
      } else if (data.paired) {
        if (studioDev && (data.childName !== studioDev.childName || data.familyName !== studioDev.familyName || Boolean(data.isParent) !== Boolean(studioDev.isParent))) {
          saveStoredStudioDevice({
            ...studioDev,
            childName: data.childName,
            familyName: data.familyName,
            isParent: Boolean(data.isParent),
          });
        }
        if (window.CleanStudioLinkGate) window.CleanStudioLinkGate.unlock();
      }
      if (typeof data.dailyUsed === "number") {
        syncDailyMessageCount(data.dailyUsed);
      }
      updateStatusUI();
    }
  } catch {
    updateStatusUI();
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
    showToast(`You're out of inquiries for today (${limit}/${limit} used). Come back tomorrow!`, 5500);
    updateStatusUI();
    return;
  }

  if (isLocallyInQuietHours()) {
    showToast(`Quiet Hours are active (${state.config.quietStart}–${state.config.quietEnd}).`);
    updateStatusUI();
    return;
  }

  closeAppMenu();
  state.sending = true;
  els.sendBtn.disabled = true;
  els.promptInput.value = "";
  resetTextareaSize();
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
        deviceToken: getStoredStudioDevice()?.token || "",
        clientMinutesOfDay,
        clientTzOffsetMinutes: now.getTimezoneOffset(),
        deviceLabel: getDeviceLabel(),
      }),
    });

    typingRow.remove();
    const data = await res.json();

    if (!res.ok) {
      if (res.status === 403 && data.linkRequired) {
        saveStoredStudioDevice(null);
        if (window.CleanStudioLinkGate) {
          window.CleanStudioLinkGate.lock(data.reply || "Parent setup required.");
        }
      }
      addMessageToUI({
        role: "assistant",
        text: data.reply || data.error || "Something went wrong. Please try again.",
        blocked: true,
        badgeLabel: data.linkRequired ? "Setup Required" : "Notice",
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

    let incremented = false;
    if (typeof data.dailyUsed === "number") {
      syncDailyMessageCount(data.dailyUsed);
    }
    if (!isBlocked) {
      state.history.push({ role: "user", text: prompt });
      state.history.push({ role: "model", text: reply });
      if (state.history.length > 16) {
        state.history = state.history.slice(-16);
      }
      if (typeof data.dailyUsed !== "number") {
        incrementDailyMessageCount();
      }
      incremented = true;
    }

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

    updateStatusUI({ justIncremented: incremented });
  } catch {
    typingRow.remove();
    addMessageToUI({
      role: "assistant",
      text: "Could not reach Clean AI right now. Please check your internet connection and try again.",
      blocked: true,
      badgeLabel: "Offline",
    });
    if (window.CleanStudioAllowlist && navigator.onLine) {
      window.CleanStudioAllowlist.reportBlocked(
        window.location.hostname || "clean-gemini.tvstandselect.workers.dev",
        "Clean AI could not reach its server. If parental controls are on, approve clean-gemini.tvstandselect.workers.dev below."
      );
    }
  } finally {
    state.sending = false;
    updateStatusUI();
    if (!els.promptInput.disabled) {
      els.promptInput.focus();
    }
  }
}

// ============================================================================
// Textarea Auto-Resize (border-box safe — no unwanted single-line scrollbar)
// ============================================================================

function resetTextareaSize() {
  els.promptInput.style.height = "";
  els.promptInput.style.overflowY = "hidden";
}

function autoResizeTextarea() {
  if (!els.promptInput.value) {
    resetTextareaSize();
    return;
  }
  els.promptInput.style.height = "auto";
  const borderHeight = els.promptInput.offsetHeight - els.promptInput.clientHeight;
  const targetHeight = Math.max(48, Math.min(els.promptInput.scrollHeight + borderHeight, 150));
  els.promptInput.style.height = `${targetHeight}px`;
  els.promptInput.style.overflowY = els.promptInput.scrollHeight + borderHeight > 150 ? "auto" : "hidden";
}

function updateCharCount() {
  const len = els.promptInput.value.length;
  els.charCount.textContent = `${len} / 1200`;
  els.composerMeta.classList.toggle("hidden", len === 0);
}

// ============================================================================
// Input Guardrails: Block Image Paste & Drag-and-Drop
// ============================================================================

function installInputGuards() {
  document.addEventListener("paste", (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === "file" || item.type.startsWith("image/") || item.type.startsWith("video/")) {
        event.preventDefault();
        showToast("Clean AI is text-only — pasting images or files is blocked.");
        return;
      }
    }
  });

  ["dragenter", "dragover", "drop"].forEach((evtName) => {
    window.addEventListener(evtName, (event) => {
      event.preventDefault();
      if (evtName === "drop") {
        showToast("Clean AI is text-only — dropping images or files is blocked.");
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

  if ("serviceWorker" in navigator) {
    let swReloading = false;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController && !swReloading) {
        swReloading = true;
        window.location.reload();
      }
    });
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
  const requestedInstall = new URLSearchParams(window.location.search).get("install") === "1";

  const getCleanAiInstallHint = () => {
    const ua = navigator.userAgent || "";
    if (/iPhone|iPad|iPod/i.test(ua)) {
      return 'To install Clean AI on iPhone/iPad: tap Share (↑) in Safari, then tap "Add to Home Screen".';
    }
    if (/Android/i.test(ua)) {
      return 'To install Clean AI: tap the menu (⋮) → "Install app". If opened from Clean Studio app, tap ⋮ → "Open in Chrome" first.';
    }
    return 'To install Clean AI: click the Install icon in your browser address bar, or open menu (⋮) → "Install Clean AI".';
  };

  const isAndroid = /Android/i.test(navigator.userAgent || "");

  const showInstallBanner = (canPrompt) => {
    if (isStandalone || !els.installBanner || !els.installBannerText || !els.installBannerBtn) return;
    if (canPrompt && deferredInstallPrompt) {
      els.installBannerText.textContent = "Install Clean AI to your home screen for standalone app mode.";
      els.installBannerBtn.textContent = "Install Now";
      els.installBannerBtn.dataset.mode = "prompt";
      els.installBannerBtn.classList.remove("hidden");
    } else if (isAndroid) {
      els.installBannerText.textContent =
        'To install Clean AI: if you see "Open in Chrome" under ⋮ (top-right), tap it first — then tap ⋮ → "Install app".';
      els.installBannerBtn.textContent = "Copy Link";
      els.installBannerBtn.dataset.mode = "copy";
      els.installBannerBtn.classList.remove("hidden");
    } else {
      els.installBannerText.textContent = getCleanAiInstallHint();
      els.installBannerBtn.classList.add("hidden");
    }
    els.installBanner.classList.remove("hidden");
  };

  // Always show "Install Clean AI" in Menu when not already running as an installed standalone app
  if (els.installAppBtn && !isStandalone) {
    els.installAppBtn.classList.remove("hidden");
  }

  const triggerInstallPrompt = async () => {
    closeAppMenu();
    if (els.installBannerBtn?.dataset.mode === "copy" && !deferredInstallPrompt) {
      try {
        await navigator.clipboard.writeText(`${window.location.origin}/?install=1`);
        showToast("Link copied! Paste it into Chrome's address bar to install.");
      } catch {
        showToast("Open clean-gemini.tvstandselect.workers.dev in Chrome to install.");
      }
      return;
    }
    if (!deferredInstallPrompt) {
      showInstallBanner(false);
      return;
    }
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    window.__cleanInstallPrompt = null;
    promptEvent.prompt();
    try {
      const choice = await promptEvent.userChoice;
      if (choice?.outcome === "accepted") {
        if (els.installAppBtn) els.installAppBtn.classList.add("hidden");
        if (els.installBanner) els.installBanner.classList.add("hidden");
        return;
      }
    } catch {
      // ignore prompt cancellation
    }
    showInstallBanner(false);
  };

  onInstallPromptReady = () => {
    if (els.installAppBtn && !isStandalone) {
      els.installAppBtn.classList.remove("hidden");
    }
    if (requestedInstall || (els.installBanner && !els.installBanner.classList.contains("hidden"))) {
      showInstallBanner(true);
    }
  };

  // If beforeinstallprompt already fired before init(), immediately reflect it
  if (deferredInstallPrompt) {
    onInstallPromptReady();
  }

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    if (els.installAppBtn) {
      els.installAppBtn.classList.add("hidden");
    }
    if (els.installBanner) {
      els.installBanner.classList.add("hidden");
    }
    showToast("Clean AI has been installed!");
  });

  if (els.installAppBtn) {
    els.installAppBtn.addEventListener("click", triggerInstallPrompt);
  }
  if (els.installBannerBtn) {
    els.installBannerBtn.addEventListener("click", triggerInstallPrompt);
  }
  if (els.dismissInstallBannerBtn && els.installBanner) {
    els.dismissInstallBannerBtn.addEventListener("click", () => {
      els.installBanner.classList.add("hidden");
    });
  }
  if (requestedInstall && !isStandalone) {
    showInstallBanner(Boolean(deferredInstallPrompt));
  }

  // Dropdown Menu handlers
  els.menuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleAppMenu();
  });

  document.addEventListener("click", (event) => {
    if (!els.menuWrapper.contains(event.target)) {
      closeAppMenu();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeAppMenu();
      closeChatsDrawer();
    }
  });

  // Saved Chats Drawer handlers
  if (els.chatsBtn) {
    els.chatsBtn.addEventListener("click", openChatsDrawer);
  }
  if (els.closeChatsDrawerBtn) {
    els.closeChatsDrawerBtn.addEventListener("click", closeChatsDrawer);
  }
  if (els.chatsDrawerBackdrop) {
    els.chatsDrawerBackdrop.addEventListener("click", (event) => {
      if (event.target === els.chatsDrawerBackdrop) closeChatsDrawer();
    });
  }
  if (els.drawerNewChatBtn) {
    els.drawerNewChatBtn.addEventListener("click", () => {
      closeChatsDrawer();
      startFreshChat();
    });
  }
  if (els.chatsSearchInput) {
    els.chatsSearchInput.addEventListener("input", renderSavedChatsList);
  }
  if (els.clearAllChatsBtn) {
    els.clearAllChatsBtn.addEventListener("click", () => {
      if (!window.confirm("Delete all saved chats on this device?")) return;
      writeSavedChats([]);
      startFreshChat();
      renderSavedChatsList();
    });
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
    closeAppMenu();
    startFreshChat();
  });

  // Initialize Parent Controls module
  initParentControls({
    getAppConfig: () => state.config,
    onSettingsSaved: () => refreshAppConfig(),
    onOpenModal: () => closeAppMenu(),
  });

  // Initialize Clean Studio Family Link UI + ?pair= auto-link
  const renderFamilyLinkModal = () => {
    const dev = getStoredStudioDevice();
    if (els.familyPairError) els.familyPairError.classList.add("hidden");
    if (els.familyUnlinkError) els.familyUnlinkError.classList.add("hidden");
    if (dev?.token) {
      els.familyLinkPairView?.classList.add("hidden");
      els.familyLinkLinkedView?.classList.remove("hidden");
      const isParent = Boolean(dev.isParent || (dev.token && dev.token.startsWith("csparent_")));
      if (els.familyLinkedStatusText) {
        els.familyLinkedStatusText.textContent = isParent
          ? `Signed in as Parent: ${state.config.childName || dev.childName || "Parent"} (${state.config.familyName || dev.familyName || "Clean Studio"}). Adult Clean mode is active across Clean AI, Clean Music, and Clean Browser.`
          : `Linked to ${state.config.childName || dev.childName || "Child Profile"} (${state.config.familyName || dev.familyName || "Clean Studio Family"}). Rules, limits, and alerts sync automatically from Clean Studio Parent Portal.`;
      }
      const unlinkBtn = document.getElementById("familyUnlinkSubmitBtn");
      const pinLabel = document.querySelector('label[for="familyUnlinkPinInput"]');
      if (els.familyUnlinkPinInput) {
        els.familyUnlinkPinInput.value = "";
        els.familyUnlinkPinInput.required = !isParent;
        els.familyUnlinkPinInput.classList.toggle("hidden", isParent);
      }
      if (pinLabel) pinLabel.classList.toggle("hidden", isParent);
      if (unlinkBtn) {
        unlinkBtn.textContent = isParent ? "Sign Out Parent Mode (All 3 Apps)" : "Unlink This Device";
      }
    } else {
      els.familyLinkLinkedView?.classList.add("hidden");
      els.familyLinkPairView?.classList.remove("hidden");
      if (els.familyPairCodeInput) els.familyPairCodeInput.value = "";
    }
  };

  const claimCode = async (code, label) => {
    const res = await fetch("/api/studio/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, deviceLabel: label || getDeviceLabel() || "Clean AI" }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not pair device.");
    const pairPayload = {
      token: data.deviceToken,
      childName: data.childName,
      familyName: data.familyName,
    };
    saveStoredStudioDevice(pairPayload);
    if (window.CleanStudioSync && window.CleanStudioSync.propagatePair(pairPayload)) {
      return data;
    }
    await refreshAppConfig();
    showToast(`Linked to ${data.childName}'s Clean Studio profile (all apps)!`);
    return data;
  };

  if (els.familyLinkBtn && els.familyLinkModal) {
    els.familyLinkBtn.addEventListener("click", () => {
      closeAppMenu();
      renderFamilyLinkModal();
      els.familyLinkModal.classList.remove("hidden");
    });
  }
  if (els.closeFamilyLinkBtn && els.familyLinkModal) {
    els.closeFamilyLinkBtn.addEventListener("click", () => {
      els.familyLinkModal.classList.add("hidden");
    });
  }
  if (els.familyLinkModal) {
    els.familyLinkModal.addEventListener("click", (e) => {
      if (e.target === els.familyLinkModal) els.familyLinkModal.classList.add("hidden");
    });
  }
  if (els.familyPairForm) {
    els.familyPairForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (els.familyPairError) els.familyPairError.classList.add("hidden");
      try {
        await claimCode(els.familyPairCodeInput.value.trim(), els.familyDeviceLabelInput?.value.trim());
        els.familyLinkModal.classList.add("hidden");
      } catch (err) {
        if (els.familyPairError) {
          els.familyPairError.textContent = err.message;
          els.familyPairError.classList.remove("hidden");
        }
      }
    });
  }
  if (els.familyUnlinkForm) {
    els.familyUnlinkForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (els.familyUnlinkError) els.familyUnlinkError.classList.add("hidden");
      const dev = getStoredStudioDevice();
      try {
        const res = await fetch("/api/studio/unlink", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceToken: dev?.token || "", pin: els.familyUnlinkPinInput.value.trim() }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Incorrect Family PIN.");
        saveStoredStudioDevice(null);
        if (window.CleanStudioSync && window.CleanStudioSync.propagateUnlink()) {
          return;
        }
        await refreshAppConfig();
        els.familyLinkModal.classList.add("hidden");
        showToast("Device unlinked across all Clean Studio apps.");
      } catch (err) {
        if (els.familyUnlinkError) {
          els.familyUnlinkError.textContent = err.message;
          els.familyUnlinkError.classList.remove("hidden");
        }
      }
    });
  }

  // Show confirmation toast after cross-app pairing/unlinking relay returns
  if (window.CleanStudioSync && typeof window.CleanStudioSync.consumeSyncResultFlags === "function") {
    const syncFlags = window.CleanStudioSync.consumeSyncResultFlags();
    if (syncFlags.pairedAll) {
      const dev = getStoredStudioDevice();
      showToast(`Paired ${dev?.childName || "this device"} across Clean AI, Clean Music & Clean Browser!`, 5500);
    } else if (syncFlags.unlinkedAll) {
      showToast("Device unlinked across all Clean Studio apps.", 5000);
    }
  }

  // Handle ?pair=123456 direct link from Parent Portal
  const pairParam = new URLSearchParams(window.location.search).get("pair");
  if (pairParam && /^\d{6}$/.test(pairParam)) {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("pair");
    window.history.replaceState({}, "", cleanUrl.toString());
    claimCode(pairParam, "Clean AI").catch((err) => {
      showToast(err.message, 6000);
      if (window.CleanStudioLinkGate) window.CleanStudioLinkGate.lock(err.message);
    });
  }

  updateStatusUI();
  refreshAppConfig();
  setInterval(refreshAppConfig, 60000);
}

init();
