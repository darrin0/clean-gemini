// ============================================================================
// Clean AI (Clean Studio) — Cloudflare Worker Backend
// Enforces zero-image CSP headers, server-side child safety, hidden Gemini API
// key, Parent PIN verification (Web Crypto), signed settings, and optional D1
// ============================================================================

import {
  ALLOWED_TEXT_MODELS,
  DEFAULT_PARENT_SETTINGS,
  GEMINI_SAFETY_SETTINGS,
  HIGH_SEVERITY_CATEGORIES,
  SAFETY_CATEGORIES,
  buildSystemInstruction,
  evaluateInputSafety,
  evaluateQuestionableContent,
  isWithinQuietHours,
  sanitizeAndCheckOutput,
  sanitizeParentSettings,
} from "./safety.js";
import {
  authenticateParentForApps,
  claimPairingCode,
  getDeviceSkin,
  recordStudioActivityAndNotify,
  resolvePairedDevice,
  resolveStudioAccess,
  saveDeviceSkin,
  submitStudioBugReport,
  unlinkDeviceWithPin,
} from "./studio-lib.js";

const MAX_CHAT_BODY_BYTES = 24576; // 24 KB max JSON text-only chat request
const MAX_UPLOAD_ATTACHMENTS = 3;
const MAX_SINGLE_FILE_BYTES = 12 * 1024 * 1024; // 12 MB max per file
const MAX_TOTAL_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB total attachments per message
const MAX_TEXT_FILE_CHARS = 50000;
const MAX_SETTINGS_BODY_BYTES = 16384; // 16 KB max settings request

const ALLOWED_INLINE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/mpeg",
  "video/3gpp",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/ogg",
  "audio/mp4",
  "audio/aac",
  "audio/webm",
  "audio/flac",
  "audio/x-m4a",
]);

const ALLOWED_TEXT_MIME_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/html",
  "text/css",
  "text/javascript",
  "application/javascript",
  "application/json",
  "application/xml",
  "text/xml",
]);

const TEXT_FILE_EXT_RE = /\.(?:txt|md|markdown|csv|json|js|mjs|cjs|ts|tsx|jsx|py|html?|css|xml|ya?ml|log|sql|java|c|cpp|h|cs|go|rs|rb|php|sh|ps1)$/i;
const INLINE_EXT_MIME_MAP = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mpeg: "video/mpeg",
  mpg: "video/mpeg",
  "3gp": "video/3gpp",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
};
const MAX_PROMPT_CHARS = 1200;
const MAX_HISTORY_TURNS = 10;
const MAX_HISTORY_TURN_CHARS = 800;
const PARENT_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

// Block ALL external images, data/blob images, videos, audio, embeds, and frames at the HTTP header layer.
// img-src 'self' allows ONLY our two static same-origin PWA launcher icons (/icons/icon-192.png, /icons/icon-512.png);
// every other image path or image/* MIME type is blocked with 403 below.
const STRICT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "manifest-src 'self'",
  "media-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const ALLOWED_PWA_ICON_PATHS = new Set([
  "/icons/icon-192.png",
  "/icons/icon-192-maskable.png",
  "/icons/icon-512.png",
  "/icons/icon-512-maskable.png",
  "/icons/logo-suite.png",
  "/icons/logo-ai.png",
  "/icons/logo-music.png",
  "/icons/logo-browser.png",
  "/icons/logo-code.png",
]);
const BLOCKED_MEDIA_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif|tiff?|heic|mp4|webm|mov|m4v|mp3|wav|ogg|pdf)$/i;

const GEMINI_BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
]);

function applySecurityHeaders(headers) {
  headers.set("Content-Security-Policy", STRICT_CSP);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(self), geolocation=(), display-capture=(), picture-in-picture=()"
  );
  return headers;
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  const headers = applySecurityHeaders(
    new Headers({
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    })
  );
  return new Response(JSON.stringify(payload), { status, headers });
}

async function readBoundedJson(request, maxBytes) {
  const contentLength = Number(request.headers.get("content-length") || "0");
  if (contentLength > maxBytes) {
    throw Object.assign(new Error("Request payload too large"), { status: 413 });
  }
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    throw Object.assign(new Error("Request payload too large"), { status: 413 });
  }
  const text = new TextDecoder().decode(buffer);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

// ============================================================================
// Web Crypto Helpers (Constant-time PIN check + HMAC-SHA256 tokens)
// ============================================================================

function toBase64Url(bytes) {
  let binary = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function verifySecretConstantTime(provided, expected) {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(provided || ""))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(expected || ""))),
  ]);
  return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}

async function getSigningKey(env, purpose) {
  const secretSeed = env.SESSION_SECRET || `${env.PARENT_PIN || ""}:${env.GEMINI_API_KEY || ""}`;
  if (!secretSeed || secretSeed === ":") {
    return null;
  }
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`clean-gemini:${purpose}:${secretSeed}`)
  );
  return crypto.subtle.importKey(
    "raw",
    keyMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function signPayload(env, purpose, payloadObj) {
  const key = await getSigningKey(env, purpose);
  if (!key) return null;
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payloadObj)));
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return `${payloadB64}.${toBase64Url(sig)}`;
}

async function verifySignedPayload(env, purpose, token) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const key = await getSigningKey(env, purpose);
  if (!key) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  try {
    const expectedSig = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(payloadB64)
    );
    const providedSig = fromBase64Url(sigB64);
    const expectedBytes = new Uint8Array(expectedSig);
    if (providedSig.byteLength !== expectedBytes.byteLength) return null;
    const valid = crypto.subtle.timingSafeEqual(providedSig, expectedBytes);
    if (!valid) return null;
    const decoded = new TextDecoder().decode(fromBase64Url(payloadB64));
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

async function requireParentAuth(request, env) {
  const authHeader = request.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return { ok: false, response: jsonResponse({ error: "Parent authentication required" }, 401) };
  }
  const token = authHeader.slice(7).trim();
  const session = await verifySignedPayload(env, "parent-session", token);
  if (!session || typeof session.exp !== "number" || Date.now() > session.exp) {
    return { ok: false, response: jsonResponse({ error: "Parent session expired" }, 401) };
  }
  return { ok: true, session };
}

// ============================================================================
// Optional D1 Storage Helpers (works seamlessly with or without D1 bound)
// ============================================================================

async function ensureD1Tables(db) {
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS parent_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS chat_audit_log (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        device_label TEXT DEFAULT '',
        prompt_text TEXT NOT NULL,
        response_text TEXT NOT NULL,
        blocked INTEGER NOT NULL DEFAULT 0,
        block_stage TEXT DEFAULT '',
        block_category TEXT DEFAULT '',
        block_reason TEXT DEFAULT '',
        age_preset TEXT DEFAULT 'strict_under_10'
      )`
    ),
  ]);
}

async function loadParentSettings(env, signedSettingsToken) {
  // 1. Prefer centralized D1 storage when attached
  if (env.DB) {
    try {
      await ensureD1Tables(env.DB);
      const row = await env.DB.prepare(
        "SELECT settings_json FROM parent_settings WHERE id = 1"
      ).first();
      if (row && row.settings_json) {
        return sanitizeParentSettings(JSON.parse(row.settings_json));
      }
    } catch (error) {
      console.error(
        JSON.stringify({
          message: "d1 load settings failed",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }
  }

  // 2. Otherwise accept HMAC-signed parent settings token (tamper-proof)
  if (signedSettingsToken) {
    const verified = await verifySignedPayload(env, "parent-settings", signedSettingsToken);
    if (verified && verified.settings) {
      return sanitizeParentSettings(verified.settings);
    }
  }

  // 3. Always fall back to strict child-safe defaults
  return sanitizeParentSettings(DEFAULT_PARENT_SETTINGS);
}

async function writeAuditLogToD1(env, entry) {
  if (!env.DB) return;
  try {
    await ensureD1Tables(env.DB);
    await env.DB.prepare(
      `INSERT INTO chat_audit_log (
        id, created_at, device_label, prompt_text, response_text,
        blocked, block_stage, block_category, block_reason, age_preset
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        entry.id,
        entry.createdAt,
        String(entry.deviceLabel || "").slice(0, 60),
        String(entry.prompt || "").slice(0, 1200),
        String(entry.response || "").slice(0, 2000),
        entry.blocked ? 1 : 0,
        String(entry.blockStage || "").slice(0, 40),
        String(entry.blockCategory || "").slice(0, 60),
        String(entry.blockReason || "").slice(0, 200),
        String(entry.agePreset || "strict_under_10")
      )
      .run();
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "d1 audit log write failed",
        error: error instanceof Error ? error.message : String(error),
      })
    );
  }
}

// ============================================================================
// Gemini Text-Only REST Call
// ============================================================================

function getSafeModelName(env) {
  const configured = String(env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  return ALLOWED_TEXT_MODELS.has(configured) ? configured : "gemini-3.5-flash-lite";
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(""));
}

function formatUploadBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${n} B`;
}

function resolveAttachmentSpec(fileName, rawMime) {
  const safeName = String(fileName || "file").replace(/[^\w.\-\s()]/g, "_").trim().slice(0, 80) || "file";
  let mime = String(rawMime || "").split(";")[0].trim().toLowerCase();
  if (mime === "image/jpg") mime = "image/jpeg";
  if (mime === "audio/x-m4a") mime = "audio/mp4";

  const extMatch = safeName.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : "";

  if (ALLOWED_TEXT_MIME_TYPES.has(mime) || TEXT_FILE_EXT_RE.test(safeName)) {
    return { ok: true, kind: "text", name: safeName, mimeType: mime || "text/plain" };
  }
  if (!mime && ext && INLINE_EXT_MIME_MAP[ext]) {
    mime = INLINE_EXT_MIME_MAP[ext];
  }
  if (ALLOWED_INLINE_MIME_TYPES.has(mime)) {
    const normalized = mime === "audio/mp3" ? "audio/mpeg" : mime === "audio/x-m4a" ? "audio/mp4" : mime;
    return { ok: true, kind: "inline", name: safeName, mimeType: normalized };
  }
  if (/\.(?:docx?|xlsx?|pptx?)$/i.test(safeName)) {
    return {
      ok: false,
      error: `Clean AI can't open .${ext} Office files directly yet — save it as a PDF or take a photo/screenshot and upload that!`,
    };
  }
  return {
    ok: false,
    error: `Unsupported file type (${safeName}). Upload pictures (JPG/PNG/WebP/HEIC), PDFs, text/code files, audio, or short videos (MP4/MOV/WebM).`,
  };
}

function buildSanitizedContents(history, prompt, attachments = []) {
  const contents = [];
  if (Array.isArray(history)) {
    const recent = history.slice(-MAX_HISTORY_TURNS);
    for (const turn of recent) {
      if (!turn || typeof turn !== "object") continue;
      const role = turn.role === "model" ? "model" : turn.role === "user" ? "user" : null;
      const text = typeof turn.text === "string" ? turn.text.trim().slice(0, MAX_HISTORY_TURN_CHARS) : "";
      if (!role || !text) continue;
      contents.push({ role, parts: [{ text }] });
    }
  }

  const userParts = [];
  for (const att of attachments) {
    if (att.kind === "text") {
      userParts.push({
        text: `[Attached file: ${att.name}]\n${att.textContent}`,
      });
    } else if (att.kind === "inline" && att.base64Data) {
      userParts.push({
        inlineData: {
          mimeType: att.mimeType,
          data: att.base64Data,
        },
      });
    }
  }
  userParts.push({ text: prompt });
  contents.push({ role: "user", parts: userParts });
  return contents;
}

async function callGeminiTextOnly(env, prompt, history, settings, attachments = []) {
  const model = getSafeModelName(env);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const body = {
    systemInstruction: {
      parts: [{ text: buildSystemInstruction(settings) }],
    },
    contents: buildSanitizedContents(history, prompt, attachments),
    safetySettings: GEMINI_SAFETY_SETTINGS,
    generationConfig: {
      responseModalities: ["TEXT"],
      temperature:
        settings.agePreset === "strict_under_10"
          ? 0.55
          : settings.agePreset === "adult_clean"
            ? 0.7
            : 0.65,
      maxOutputTokens: settings.agePreset === "adult_clean" ? 1800 : 1000,
    },
  };

  const upstream = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
    },
    body: JSON.stringify(body),
  });

  if (!upstream.ok) {
    const errText = await upstream.text();
    console.error(
      JSON.stringify({
        message: "gemini api error",
        status: upstream.status,
        detail: errText.slice(0, 400),
      })
    );
    return {
      ok: false,
      status: upstream.status,
      error: "Clean AI could not answer right now. Please try again in a moment.",
    };
  }

  const data = await upstream.json();

  // Check prompt-level safety blocks from Gemini
  if (data?.promptFeedback?.blockReason) {
    return {
      ok: true,
      geminiBlocked: true,
      blockReason: `Gemini prompt block: ${data.promptFeedback.blockReason}`,
      text: "",
    };
  }

  const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : null;
  if (!candidate) {
    return {
      ok: true,
      geminiBlocked: true,
      blockReason: "Gemini returned no safe candidate",
      text: "",
    };
  }

  if (candidate.finishReason && GEMINI_BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
    return {
      ok: true,
      geminiBlocked: true,
      blockReason: `Gemini finishReason: ${candidate.finishReason}`,
      text: "",
    };
  }

  // Extract ONLY plain text parts; discard any inlineData / fileData / non-text parts
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const textChunks = [];
  for (const part of parts) {
    if (part && typeof part.text === "string") {
      textChunks.push(part.text);
    }
  }

  return {
    ok: true,
    geminiBlocked: false,
    text: textChunks.join("\n").trim(),
  };
}

// ============================================================================
// API Route Handlers
// ============================================================================

function getLocalDayStartIso(rawTzOffsetMinutes) {
  const tzOffset = Number.isFinite(Number(rawTzOffsetMinutes))
    ? Math.max(-840, Math.min(840, Math.round(Number(rawTzOffsetMinutes))))
    : 0;
  // JS getTimezoneOffset() returns UTC - local in minutes (e.g. +420 for UTC-7)
  const offsetMs = tzOffset * 60 * 1000;
  const localNow = new Date(Date.now() - offsetMs);
  const localMidnightUtcMs =
    Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate()) + offsetMs;
  return new Date(localMidnightUtcMs).toISOString();
}

async function countTodayAllowedMessagesInD1(env, dayStartIso) {
  if (!env.DB) return null;
  try {
    await ensureD1Tables(env.DB);
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM chat_audit_log WHERE blocked = 0 AND created_at >= ?"
    )
      .bind(dayStartIso)
      .first();
    return Number(row?.cnt || 0);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "d1 daily count query failed",
        error: error instanceof Error ? error.message : String(error),
      })
    );
    return null;
  }
}

function buildSettingsFromPaired(paired) {
  const p = paired.policy || {};
  const ai = p.ai || {};
  return sanitizeParentSettings({
    agePreset: ai.agePreset,
    categories: ai.categories,
    customBlockedWords: p.customBlockedWords || [],
    dailyMessageLimit: ai.dailyMessageLimit,
    quietHoursEnabled: p.quietHoursEnabled,
    quietStart: p.quietStart,
    quietEnd: p.quietEnd,
    homeworkHelperMode: ai.homeworkHelperMode,
  });
}

async function countTodayChildAiMessages(env, childId, dayStartIso) {
  if (!env.STUDIO_DB || !childId) return null;
  try {
    const row = await env.STUDIO_DB.prepare(
      `SELECT COUNT(*) AS cnt FROM activity_events
       WHERE child_id = ? AND app = 'ai' AND severity IN ('normal', 'questionable') AND created_at >= ?`
    )
      .bind(childId, dayStartIso)
      .first();
    return Number(row?.cnt || 0);
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "studio child daily count failed",
        error: error instanceof Error ? error.message : String(error),
      })
    );
    return null;
  }
}

async function touchStudioDeviceLastSeen(env, deviceId) {
  if (!env.STUDIO_DB || !deviceId) return;
  try {
    await env.STUDIO_DB.prepare("UPDATE device_links SET last_seen_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), deviceId)
      .run();
  } catch {
    // non-fatal
  }
}

async function handleStudioPair(request, env) {
  if (!env.STUDIO_DB) {
    return jsonResponse({ error: "Clean Studio Family Accounts database is not connected." }, 503);
  }
  const body = await readBoundedJson(request, 2048);
  const result = await claimPairingCode(env.STUDIO_DB, body.code, "ai", body.deviceLabel || "Clean AI");
  if (!result.ok) {
    return jsonResponse({ error: result.error }, result.status || 400);
  }
  return jsonResponse({
    paired: true,
    deviceToken: result.deviceToken,
    deviceId: result.deviceId,
    familyName: result.familyName,
    childId: result.childId,
    childName: result.childName,
    paused: result.paused,
    policy: result.policy,
  });
}

async function handleStudioUnlink(request, env) {
  if (!env.STUDIO_DB) {
    return jsonResponse({ unlinked: true });
  }
  const body = await readBoundedJson(request, 2048);
  const token = body.deviceToken || request.headers.get("X-Studio-Device-Token") || "";
  const pin = String(body.pin || "").trim();
  const result = await unlinkDeviceWithPin(env.STUDIO_DB, token, pin);
  if (!result.ok) {
    return jsonResponse({ error: result.error }, result.status || 401);
  }
  return jsonResponse({ unlinked: true });
}

async function handleStudioParentLogin(request, env) {
  const body = await readBoundedJson(request, 2048);
  const result = await authenticateParentForApps(env, body.email, body.password);
  if (!result.ok) {
    return jsonResponse({ ok: false, error: result.error }, result.status || 401);
  }
  return jsonResponse(result);
}

async function handleStudioPolicy(request, env, ctx) {
  const token = request.headers.get("X-Studio-Device-Token") || "";
  if (!env.STUDIO_DB || !token) {
    return jsonResponse({ paired: false, linkRequired: Boolean(env.STUDIO_DB) });
  }
  const paired = await resolveStudioAccess(env, token);
  if (!paired) {
    return jsonResponse({ paired: false, revoked: true, linkRequired: true });
  }
  if (paired.deviceId) ctx.waitUntil(touchStudioDeviceLastSeen(env, paired.deviceId));
  const deviceSkin = await getDeviceSkin(env, token);
  return jsonResponse({
    paired: true,
    isParent: Boolean(paired.isParent),
    childName: paired.childName,
    familyName: paired.familyName,
    paused: paired.paused,
    policy: paired.policy,
    deviceSkin,
  });
}

async function handleStudioSkin(request, env) {
  const token = request.headers.get("X-Studio-Device-Token") || "";
  if (!env.STUDIO_DB || !token) {
    return jsonResponse({ ok: false, error: "Link this device to Clean Studio first." }, 401);
  }
  const paired = await resolveStudioAccess(env, token);
  if (!paired) {
    return jsonResponse({ ok: false, revoked: true, error: "Device link expired." }, 401);
  }
  const body = await readBoundedJson(request, 2048);
  const result = await saveDeviceSkin(env, token, body);
  return jsonResponse(result, result.ok ? 200 : result.status || 400);
}

async function handleGetConfig(request, env, ctx) {
  const url = new URL(request.url);
  const studioToken = request.headers.get("X-Studio-Device-Token") || "";
  const dayStartIso = getLocalDayStartIso(url.searchParams.get("tzOffset"));

  let paired = null;
  let studioRevoked = false;
  if (studioToken && env.STUDIO_DB) {
    paired = await resolveStudioAccess(env, studioToken);
    if (paired) {
      if (paired.deviceId) ctx.waitUntil(touchStudioDeviceLastSeen(env, paired.deviceId));
    } else {
      studioRevoked = true;
    }
  }

  let settings;
  let dailyUsed;
  if (paired) {
    settings = buildSettingsFromPaired(paired);
    dailyUsed = paired.isParent
      ? 0
      : await countTodayChildAiMessages(env, paired.childId, dayStartIso);
  } else {
    const signedToken = request.headers.get("X-Parent-Settings-Token") || "";
    settings = await loadParentSettings(env, signedToken);
    dailyUsed = await countTodayAllowedMessagesInD1(env, dayStartIso);
  }

  const activeCount = Object.values(settings.categories).filter(Boolean).length;
  const deviceSkin = paired ? await getDeviceSkin(env, studioToken) : null;

  return jsonResponse({
    geminiConfigured: Boolean(env.GEMINI_API_KEY),
    parentPinConfigured: Boolean(env.PARENT_PIN),
    d1Enabled: Boolean(env.DB),
    studioConnected: Boolean(env.STUDIO_DB),
    paired: Boolean(paired),
    isParent: Boolean(paired?.isParent),
    linkRequired: Boolean(env.STUDIO_DB && !paired),
    studioRevoked,
    childName: paired ? paired.childName : "",
    familyName: paired ? paired.familyName : "",
    paused: paired ? paired.paused : false,
    aiEnabled: paired ? paired.policy.ai.enabled : true,
    deviceSkin,
    model: getSafeModelName(env),
    agePreset: settings.agePreset,
    dailyMessageLimit: settings.dailyMessageLimit,
    dailyUsed: typeof dailyUsed === "number" ? dailyUsed : null,
    quietHoursEnabled: settings.quietHoursEnabled,
    quietStart: settings.quietStart,
    quietEnd: settings.quietEnd,
    homeworkHelperMode: settings.homeworkHelperMode,
    activeSafetyRuleCount: activeCount + settings.customBlockedWords.length,
    categories: SAFETY_CATEGORIES,
  });
}

async function handleChat(request, env, ctx) {
  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      {
        error:
          "Clean AI is not connected to an AI API key yet. A parent needs to set GEMINI_API_KEY in Cloudflare Worker Secrets.",
      },
      503
    );
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let body = {};
  const processedAttachments = [];

  if (contentType.includes("multipart/form-data")) {
    let formData;
    try {
      formData = await request.formData();
    } catch {
      return jsonResponse({ error: "Could not read uploaded file data. Please try a smaller file." }, 400);
    }

    const metaRaw = formData.get("meta");
    if (typeof metaRaw === "string" && metaRaw.trim()) {
      try {
        body = JSON.parse(metaRaw);
      } catch {
        return jsonResponse({ error: "Invalid chat metadata" }, 400);
      }
    }

    const uploadedFiles = formData
      .getAll("files")
      .filter((entry) => entry && typeof entry === "object" && typeof entry.arrayBuffer === "function");

    if (uploadedFiles.length > MAX_UPLOAD_ATTACHMENTS) {
      return jsonResponse(
        { error: `Please attach up to ${MAX_UPLOAD_ATTACHMENTS} files at a time.` },
        400
      );
    }

    let totalBytes = 0;
    for (const file of uploadedFiles) {
      const spec = resolveAttachmentSpec(file.name, file.type);
      if (!spec.ok) {
        return jsonResponse({ error: spec.error }, 400);
      }
      const size = Number(file.size) || 0;
      if (size <= 0) {
        return jsonResponse({ error: `The file "${spec.name}" appears to be empty.` }, 400);
      }
      if (size > MAX_SINGLE_FILE_BYTES) {
        return jsonResponse(
          {
            error: `"${spec.name}" is ${formatUploadBytes(size)} (max ${formatUploadBytes(
              MAX_SINGLE_FILE_BYTES
            )} per file). Try a shorter video clip or smaller file.`,
          },
          413
        );
      }
      totalBytes += size;
      if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
        return jsonResponse(
          {
            error: `Total upload size exceeds ${formatUploadBytes(
              MAX_TOTAL_UPLOAD_BYTES
            )}. Please upload fewer or smaller files.`,
          },
          413
        );
      }

      const buf = await file.arrayBuffer();
      if (spec.kind === "text") {
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(buf).slice(0, MAX_TEXT_FILE_CHARS);
        processedAttachments.push({
          kind: "text",
          name: spec.name,
          mimeType: spec.mimeType,
          size,
          textContent: decoded,
        });
      } else {
        processedAttachments.push({
          kind: "inline",
          name: spec.name,
          mimeType: spec.mimeType,
          size,
          base64Data: arrayBufferToBase64(buf),
        });
      }
    }
  } else {
    body = await readBoundedJson(request, MAX_CHAT_BODY_BYTES);
  }

  const rawPrompt = typeof body.message === "string" ? body.message.trim().slice(0, MAX_PROMPT_CHARS) : "";
  const prompt =
    rawPrompt ||
    (processedAttachments.length > 0
      ? "Please review the attached file(s) and explain what you see."
      : "");
  const attachmentSummaryLabel =
    processedAttachments.length > 0
      ? ` [Attached: ${processedAttachments
          .map((a) => `${a.name} (${formatUploadBytes(a.size)})`)
          .join(", ")}]`
      : "";
  const promptForAudit = `${rawPrompt || "(Uploaded file for review)"}${attachmentSummaryLabel}`.slice(0, 1400);
  const history = Array.isArray(body.history) ? body.history : [];
  const signedSettingsToken =
    typeof body.settingsToken === "string" ? body.settingsToken : "";
  const clientMinutesOfDay = Number.isInteger(body.clientMinutesOfDay)
    ? body.clientMinutesOfDay
    : -1;
  const clientTzOffsetMinutes = Number.isFinite(Number(body.clientTzOffsetMinutes))
    ? Number(body.clientTzOffsetMinutes)
    : 0;
  const deviceLabel = typeof body.deviceLabel === "string" ? body.deviceLabel.slice(0, 60) : "";
  const studioToken =
    (typeof body.deviceToken === "string" ? body.deviceToken : "") ||
    request.headers.get("X-Studio-Device-Token") ||
    "";

  let paired = null;
  if (studioToken && env.STUDIO_DB) {
    paired = await resolveStudioAccess(env, studioToken);
    if (paired && paired.deviceId) {
      ctx.waitUntil(touchStudioDeviceLastSeen(env, paired.deviceId));
    }
  }

  // Enforce Mandatory Link Gate: require a valid child device link OR signed-in parent
  if (env.STUDIO_DB && !paired) {
    return jsonResponse(
      {
        blocked: true,
        linkRequired: true,
        category: "link_required",
        categoryLabel: "Parent Setup Required",
        reply:
          "Parent setup is required before using Clean AI. Enter a 6-digit pairing code from Clean Studio (or sign in as a parent).",
      },
      403
    );
  }

  // Enforce Parent Pause or AI Disabled from Clean Studio Parent Portal
  if (paired && (paired.paused || !paired.policy.ai.enabled)) {
    return jsonResponse({
      blocked: true,
      paused: true,
      category: "family_paused",
      categoryLabel: "Parent Pause",
      reply: paired.paused
        ? "Your parent paused Clean Studio apps for now. Check in with them when you're ready!"
        : "Clean AI is currently turned off for your profile in Clean Studio Parent Portal.",
    });
  }

  const settings = paired
    ? buildSettingsFromPaired(paired)
    : await loadParentSettings(env, signedSettingsToken);

  // Check Quiet Hours first
  if (isWithinQuietHours(settings, clientMinutesOfDay)) {
    return jsonResponse({
      blocked: true,
      quietHours: true,
      category: "quiet_hours",
      reply: `Clean AI is resting for quiet hours (${settings.quietStart} to ${settings.quietEnd}). Come back tomorrow to chat and learn!`,
    });
  }

  // Server-side Daily Inquiry Limit Gate (per-child in STUDIO_DB when paired, else legacy D1)
  let serverDailyUsed = null;
  if (settings.dailyMessageLimit > 0 && (paired || env.DB)) {
    const dayStartIso = getLocalDayStartIso(clientTzOffsetMinutes);
    serverDailyUsed = paired
      ? await countTodayChildAiMessages(env, paired.childId, dayStartIso)
      : await countTodayAllowedMessagesInD1(env, dayStartIso);
    if (typeof serverDailyUsed === "number" && serverDailyUsed >= settings.dailyMessageLimit) {
      return jsonResponse({
        blocked: true,
        dailyLimitReached: true,
        dailyUsed: serverDailyUsed,
        category: "daily_limit",
        categoryLabel: "Daily Limit",
        reply: `You're out of inquiries for today (${settings.dailyMessageLimit} of ${settings.dailyMessageLimit} used). Great job learning — come back tomorrow for more!`,
      });
    }
  }

  // Layer 1: Server-side Input Safety Gate (runs BEFORE Gemini is ever called)
  // Also scan any uploaded plain-text file content for blocked topics/words
  const textAttachmentSample = processedAttachments
    .filter((a) => a.kind === "text" && a.textContent)
    .map((a) => a.textContent.slice(0, 4000))
    .join("\n");
  const inputToCheck = textAttachmentSample ? `${prompt}\n${textAttachmentSample}` : prompt;
  const inputVerdict = evaluateInputSafety(inputToCheck, settings);
  if (!inputVerdict.allowed) {
    const auditEntry = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      deviceLabel: paired ? `${paired.childName} (${paired.deviceLabel})` : deviceLabel,
      prompt: promptForAudit,
      response: inputVerdict.kidMessage,
      blocked: true,
      blockStage: "input",
      blockCategory: inputVerdict.category,
      blockReason: inputVerdict.reason,
      agePreset: settings.agePreset,
    };

    console.log(
      JSON.stringify({
        message: "chat blocked at input",
        category: inputVerdict.category,
        agePreset: settings.agePreset,
      })
    );
    ctx.waitUntil(writeAuditLogToD1(env, auditEntry));
    if (paired && inputVerdict.category !== "empty") {
      const sev = HIGH_SEVERITY_CATEGORIES.has(inputVerdict.category) ? "block_high" : "block";
      ctx.waitUntil(
        recordStudioActivityAndNotify(env, paired, {
          app: "ai",
          severity: sev,
          category: inputVerdict.category,
          summary: `Blocked (${inputVerdict.label}): "${promptForAudit.slice(0, 120)}"`,
          detail: `Prompt:\n${promptForAudit}\n\nReason: ${inputVerdict.reason}`,
          meta: { stage: "input", prompt: promptForAudit.slice(0, 120) },
        })
      );
    }

    return jsonResponse({
      blocked: true,
      blockStage: "input",
      category: inputVerdict.category,
      categoryLabel: inputVerdict.label,
      reply: inputVerdict.kidMessage,
      auditId: auditEntry.id,
    });
  }

  // Layer 2: Call Gemini in strict text-only output mode with BLOCK_LOW_AND_ABOVE
  const geminiResult = await callGeminiTextOnly(env, prompt, history, settings, processedAttachments);
  if (!geminiResult.ok) {
    return jsonResponse({ error: geminiResult.error }, 502);
  }

  if (geminiResult.geminiBlocked) {
    const fallbackReply =
      settings.agePreset === "adult_clean"
        ? "Clean AI keeps core clean-content and zero-media filters active, so I can't review or answer that."
        : "I can't answer or review that here because Clean AI is a kid-safe space. Want to ask about science, animals, space, homework, or a fun story instead?";
    const auditEntry = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      deviceLabel: paired ? `${paired.childName} (${paired.deviceLabel})` : deviceLabel,
      prompt: promptForAudit,
      response: fallbackReply,
      blocked: true,
      blockStage: "gemini_safety",
      blockCategory: "gemini_safety",
      blockReason: geminiResult.blockReason,
      agePreset: settings.agePreset,
    };
    console.log(
      JSON.stringify({
        message: "chat blocked by gemini safety",
        reason: geminiResult.blockReason,
      })
    );
    ctx.waitUntil(writeAuditLogToD1(env, auditEntry));
    if (paired) {
      ctx.waitUntil(
        recordStudioActivityAndNotify(env, paired, {
          app: "ai",
          severity: "block_high",
          category: "gemini_safety",
          summary: `Blocked by AI Safety Shield: "${promptForAudit.slice(0, 120)}"`,
          detail: `Prompt:\n${promptForAudit}\n\nReason: ${geminiResult.blockReason}`,
          meta: { stage: "gemini_safety" },
        })
      );
    }

    return jsonResponse({
      blocked: true,
      blockStage: "gemini_safety",
      category: "gemini_safety",
      categoryLabel: "AI Safety Shield",
      reply: fallbackReply,
      auditId: auditEntry.id,
    });
  }

  // Layer 3: Server-side Output Sanitizer & Safety Post-Filter
  const outputVerdict = sanitizeAndCheckOutput(geminiResult.text, settings);
  if (!outputVerdict.allowed) {
    const auditEntry = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      deviceLabel: paired ? `${paired.childName} (${paired.deviceLabel})` : deviceLabel,
      prompt: promptForAudit,
      response: outputVerdict.kidMessage,
      blocked: true,
      blockStage: "output",
      blockCategory: outputVerdict.category,
      blockReason: outputVerdict.reason,
      agePreset: settings.agePreset,
    };
    console.log(
      JSON.stringify({
        message: "chat blocked at output",
        category: outputVerdict.category,
      })
    );
    ctx.waitUntil(writeAuditLogToD1(env, auditEntry));
    if (paired) {
      const sev = HIGH_SEVERITY_CATEGORIES.has(outputVerdict.category) ? "block_high" : "block";
      ctx.waitUntil(
        recordStudioActivityAndNotify(env, paired, {
          app: "ai",
          severity: sev,
          category: outputVerdict.category,
          summary: `Output blocked (${outputVerdict.label}) for prompt: "${promptForAudit.slice(0, 110)}"`,
          detail: `Prompt:\n${promptForAudit}\n\nReason: ${outputVerdict.reason}`,
          meta: { stage: "output" },
        })
      );
    }

    return jsonResponse({
      blocked: true,
      blockStage: "output",
      category: outputVerdict.category,
      categoryLabel: outputVerdict.label,
      reply: outputVerdict.kidMessage,
      auditId: auditEntry.id,
    });
  }

  // Safe text-only response ready!
  const auditEntry = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    deviceLabel: paired ? `${paired.childName} (${paired.deviceLabel})` : deviceLabel,
    prompt: promptForAudit,
    response: outputVerdict.text,
    blocked: false,
    blockStage: "",
    blockCategory: "",
    blockReason:
      outputVerdict.redactions.length > 0
        ? `Sanitized: ${outputVerdict.redactions.join(", ")}`
        : "",
    agePreset: settings.agePreset,
  };
  await writeAuditLogToD1(env, auditEntry);
  const nextDailyUsed = typeof serverDailyUsed === "number" ? serverDailyUsed + 1 : null;

  if (paired) {
    const questionable = evaluateQuestionableContent(prompt);
    await recordStudioActivityAndNotify(env, paired, {
      app: "ai",
      severity: questionable.flagged ? "questionable" : "normal",
      category: questionable.flagged ? questionable.category : "chat",
      summary: questionable.flagged
        ? `${questionable.label}: "${promptForAudit.slice(0, 120)}"`
        : `Asked: "${promptForAudit.slice(0, 130)}"`,
      detail: `Prompt:\n${promptForAudit}\n\nClean AI Reply:\n${outputVerdict.text.slice(0, 750)}`,
      meta: {
        redactions: outputVerdict.redactions,
        attachments: processedAttachments.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size })),
      },
    });

    if (
      typeof nextDailyUsed === "number" &&
      settings.dailyMessageLimit > 0 &&
      (nextDailyUsed === settings.dailyMessageLimit - 10 || nextDailyUsed === settings.dailyMessageLimit)
    ) {
      const left = Math.max(0, settings.dailyMessageLimit - nextDailyUsed);
      ctx.waitUntil(
        recordStudioActivityAndNotify(env, paired, {
          app: "ai",
          severity: "limit_warning",
          category: "daily_limit",
          summary:
            left === 0
              ? `${paired.childName} reached their daily Clean AI limit (${settings.dailyMessageLimit}/${settings.dailyMessageLimit}).`
              : `${paired.childName} has ${left} Clean AI inquiries left today.`,
          detail: `Used ${nextDailyUsed} of ${settings.dailyMessageLimit} daily inquiries.`,
        })
      );
    }
  }

  return jsonResponse({
    blocked: false,
    reply: outputVerdict.text,
    redactions: outputVerdict.redactions,
    auditId: auditEntry.id,
    dailyUsed: nextDailyUsed,
  });
}

async function handleParentLogin(request, env) {
  if (!env.PARENT_PIN) {
    return jsonResponse(
      {
        error:
          "PARENT_PIN is not configured yet. Add a PARENT_PIN secret in your Cloudflare Worker settings to unlock Parent Controls.",
        pinNotConfigured: true,
      },
      503
    );
  }

  const body = await readBoundedJson(request, 2048);
  const pin = String(body.pin || "").trim();
  if (!pin) {
    return jsonResponse({ error: "Please enter your Parent PIN." }, 400);
  }

  const matches = await verifySecretConstantTime(pin, env.PARENT_PIN);
  if (!matches) {
    console.log(JSON.stringify({ message: "parent login failed" }));
    return jsonResponse({ error: "Incorrect Parent PIN." }, 401);
  }

  const exp = Date.now() + PARENT_SESSION_TTL_MS;
  const sessionToken = await signPayload(env, "parent-session", {
    role: "parent",
    jti: crypto.randomUUID(),
    exp,
  });

  if (!sessionToken) {
    return jsonResponse({ error: "Unable to create parent session." }, 500);
  }

  console.log(JSON.stringify({ message: "parent login succeeded" }));
  return jsonResponse({ token: sessionToken, expiresAt: exp });
}

async function handleGetParentSettings(request, env) {
  const auth = await requireParentAuth(request, env);
  if (!auth.ok) return auth.response;

  const signedToken = request.headers.get("X-Parent-Settings-Token") || "";
  const settings = await loadParentSettings(env, signedToken);

  return jsonResponse({
    settings,
    categories: SAFETY_CATEGORIES,
    d1Enabled: Boolean(env.DB),
  });
}

async function handleSaveParentSettings(request, env) {
  const auth = await requireParentAuth(request, env);
  if (!auth.ok) return auth.response;

  const body = await readBoundedJson(request, MAX_SETTINGS_BODY_BYTES);
  const sanitized = sanitizeParentSettings(body.settings || body);

  if (env.DB) {
    await ensureD1Tables(env.DB);
    await env.DB.prepare(
      `INSERT INTO parent_settings (id, settings_json, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`
    )
      .bind(JSON.stringify(sanitized), new Date().toISOString())
      .run();
  }

  const settingsToken = await signPayload(env, "parent-settings", {
    settings: sanitized,
    updatedAt: Date.now(),
  });

  console.log(
    JSON.stringify({
      message: "parent settings updated",
      agePreset: sanitized.agePreset,
      customWordCount: sanitized.customBlockedWords.length,
      d1Enabled: Boolean(env.DB),
    })
  );

  return jsonResponse({
    settings: sanitized,
    settingsToken,
    d1Enabled: Boolean(env.DB),
  });
}

async function handleGetParentLogs(request, env) {
  const auth = await requireParentAuth(request, env);
  if (!auth.ok) return auth.response;

  if (!env.DB) {
    return jsonResponse({ d1Enabled: false, logs: [] });
  }

  const url = new URL(request.url);
  const blockedOnly = url.searchParams.get("blockedOnly") === "1";
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || "100"), 1), 250);

  await ensureD1Tables(env.DB);
  const query = blockedOnly
    ? "SELECT * FROM chat_audit_log WHERE blocked = 1 ORDER BY created_at DESC LIMIT ?"
    : "SELECT * FROM chat_audit_log ORDER BY created_at DESC LIMIT ?";

  const result = await env.DB.prepare(query).bind(limit).all();
  return jsonResponse({
    d1Enabled: true,
    logs: Array.isArray(result.results) ? result.results : [],
  });
}

async function handleDeleteParentLogs(request, env) {
  const auth = await requireParentAuth(request, env);
  if (!auth.ok) return auth.response;

  if (env.DB) {
    await ensureD1Tables(env.DB);
    await env.DB.prepare("DELETE FROM chat_audit_log").run();
  }

  console.log(JSON.stringify({ message: "parent audit logs cleared" }));
  return jsonResponse({ cleared: true, d1Enabled: Boolean(env.DB) });
}

async function handleInternalCodeAssist(request, env) {
  if (!env.GEMINI_API_KEY) {
    return jsonResponse(
      { ok: false, error: "AI Builder is not connected to GEMINI_API_KEY yet." },
      503
    );
  }

  const studioToken = request.headers.get("X-Studio-Device-Token") || "";
  if (env.STUDIO_DB) {
    if (!studioToken) {
      return jsonResponse({ ok: false, linkRequired: true, error: "Link this device to Clean Studio first." }, 403);
    }
    const paired = await resolveStudioAccess(env, studioToken);
    if (!paired) {
      return jsonResponse({ ok: false, linkRequired: true, error: "Device link expired or unlinked." }, 403);
    }
  }

  let body = {};
  try {
    body = await readBoundedJson(request, 163840);
  } catch {
    return jsonResponse({ ok: false, error: "Invalid code-assist request payload." }, 400);
  }

  const systemText = String(body.systemInstruction || "").trim().slice(0, 18000);
  const rawContents = Array.isArray(body.contents) ? body.contents.slice(-10) : [];
  const contents = [];
  for (const turn of rawContents) {
    if (!turn || typeof turn !== "object") continue;
    const role = turn.role === "model" ? "model" : "user";
    const text = typeof turn.text === "string" ? turn.text.slice(0, 40000) : "";
    if (text.trim()) {
      contents.push({ role, parts: [{ text }] });
    }
  }
  if (!systemText || contents.length === 0) {
    return jsonResponse({ ok: false, error: "Missing prompt content." }, 400);
  }

  const model = getSafeModelName(env);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const generationConfig = {
    responseModalities: ["TEXT"],
    temperature: Math.max(0.1, Math.min(0.8, Number(body.temperature) || 0.45)),
    maxOutputTokens: Math.max(512, Math.min(12000, Number(body.maxOutputTokens) || 8192)),
  };
  if (body.responseMimeType === "application/json") {
    generationConfig.responseMimeType = "application/json";
    if (body.responseSchema && typeof body.responseSchema === "object") {
      generationConfig.responseSchema = body.responseSchema;
    }
  }

  const doUpstreamCall = async (cfg) =>
    fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents,
        safetySettings: GEMINI_SAFETY_SETTINGS,
        generationConfig: cfg,
      }),
    });

  let upstream = await doUpstreamCall(generationConfig);

  // If Gemini rejects responseSchema with 400, immediately retry with plain JSON mime type
  if (upstream.status === 400 && generationConfig.responseSchema) {
    const fallbackCfg = { ...generationConfig };
    delete fallbackCfg.responseSchema;
    upstream = await doUpstreamCall(fallbackCfg);
  } else if ([500, 502, 503, 504].includes(upstream.status)) {
    // Transient Gemini upstream error: wait briefly and retry once automatically
    await new Promise((r) => setTimeout(r, 450));
    upstream = await doUpstreamCall(generationConfig);
  }

  if (!upstream.ok) {
    const errText = await upstream.text();
    console.error(
      JSON.stringify({
        message: "gemini code-assist api error",
        status: upstream.status,
        detail: errText.slice(0, 400),
      })
    );
    return jsonResponse(
      { ok: false, error: "AI Builder could not answer right now. Please try again in a moment." },
      upstream.status === 429 ? 429 : 502
    );
  }

  const data = await upstream.json();
  if (data?.promptFeedback?.blockReason) {
    return jsonResponse({
      ok: true,
      geminiBlocked: true,
      blockReason: `Gemini prompt block: ${data.promptFeedback.blockReason}`,
      text: "",
    });
  }

  const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : null;
  if (!candidate) {
    return jsonResponse({
      ok: true,
      geminiBlocked: true,
      blockReason: "Gemini returned no safe candidate",
      text: "",
    });
  }
  if (candidate.finishReason && GEMINI_BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
    return jsonResponse({
      ok: true,
      geminiBlocked: true,
      blockReason: `Gemini finishReason: ${candidate.finishReason}`,
      text: "",
    });
  }

  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const text = parts
    .filter((p) => p && !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();

  return jsonResponse({
    ok: true,
    geminiBlocked: false,
    finishReason: candidate.finishReason || "",
    text,
  });
}

// ============================================================================
// Main Worker Entrypoint
// ============================================================================

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname;

      // Return clean empty 204 for automatic browser /favicon.ico requests (still zero image data)
      if (pathname === "/favicon.ico") {
        return new Response(null, {
          status: 204,
          headers: applySecurityHeaders(new Headers()),
        });
      }

      // Edge-level media blocker: refuse ANY image/video/audio file request except our 2 static PWA launcher icons
      const isAllowedPwaIcon = ALLOWED_PWA_ICON_PATHS.has(pathname);
      if (BLOCKED_MEDIA_EXTENSIONS.test(pathname) && !isAllowedPwaIcon) {
        return new Response("Images and media are blocked in Clean AI.", {
          status: 403,
          headers: applySecurityHeaders(
            new Headers({ "Content-Type": "text/plain; charset=utf-8" })
          ),
        });
      }

      // API Routes
      if (pathname.startsWith("/api/")) {
        if (pathname === "/api/bug-report" && request.method === "POST") {
          const body = await readBoundedJson(request, 655360);
          const result = await submitStudioBugReport(request, env, body, "ai");
          return jsonResponse(result, result.ok ? 201 : result.status || 400);
        }
        if (pathname === "/api/studio/pair" && request.method === "POST") {
          return await handleStudioPair(request, env);
        }
        if (pathname === "/api/studio/parent-login" && request.method === "POST") {
          return await handleStudioParentLogin(request, env);
        }
        if (pathname === "/api/studio/unlink" && request.method === "POST") {
          return await handleStudioUnlink(request, env);
        }
        if (pathname === "/api/studio/policy" && request.method === "GET") {
          return await handleStudioPolicy(request, env, ctx);
        }
        if (pathname === "/api/studio/skin" && request.method === "POST") {
          return await handleStudioSkin(request, env);
        }
        if (pathname === "/api/config" && request.method === "GET") {
          return await handleGetConfig(request, env, ctx);
        }
        if (pathname === "/api/chat" && request.method === "POST") {
          return await handleChat(request, env, ctx);
        }
        if (pathname === "/api/internal/code-assist" && request.method === "POST") {
          return await handleInternalCodeAssist(request, env);
        }
        if (pathname === "/api/parent/login" && request.method === "POST") {
          return await handleParentLogin(request, env);
        }
        if (pathname === "/api/parent/settings" && request.method === "GET") {
          return await handleGetParentSettings(request, env);
        }
        if (pathname === "/api/parent/settings" && request.method === "POST") {
          return await handleSaveParentSettings(request, env);
        }
        if (pathname === "/api/parent/logs" && request.method === "GET") {
          return await handleGetParentLogs(request, env);
        }
        if (pathname === "/api/parent/logs" && request.method === "DELETE") {
          return await handleDeleteParentLogs(request, env);
        }
        return jsonResponse({ error: "Not found" }, 404);
      }

      // Serve static PWA assets and attach strict Zero-Image CSP headers to every response
      const assetResponse = await env.ASSETS.fetch(request);
      const headers = applySecurityHeaders(new Headers(assetResponse.headers));

      // Double-check response MIME type — NEVER serve an image/video/audio MIME type except our 2 static PWA launcher icons
      const contentType = (headers.get("Content-Type") || "").toLowerCase();
      if (
        (contentType.startsWith("image/") && !isAllowedPwaIcon) ||
        contentType.startsWith("video/") ||
        contentType.startsWith("audio/")
      ) {
        return new Response("Images and media are blocked in Clean AI.", {
          status: 403,
          headers: applySecurityHeaders(
            new Headers({ "Content-Type": "text/plain; charset=utf-8" })
          ),
        });
      }

      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    } catch (error) {
      const status = typeof error?.status === "number" ? error.status : 500;
      const message =
        status < 500 && error instanceof Error ? error.message : "Internal server error";
      console.error(
        JSON.stringify({
          message: "unhandled worker error",
          status,
          error: error instanceof Error ? error.message : String(error),
        })
      );
      return jsonResponse({ error: message }, status);
    }
  },
};
