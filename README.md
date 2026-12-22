# Clean Gemini

A **strictly text-only, kid-safe AI learning assistant** powered by Gemini and hosted on **Cloudflare Workers**. Designed so children can explore science, homework help, coding, riddles, and stories with **zero images of any kind** and **multi-layered child safety blocks**.

---

## Defense-in-Depth Image Blocking (5 Layers)

1. **HTTP Content-Security-Policy (Edge Header + Meta Tag)**
   - Enforces `img-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none';` on every HTML, JS, CSS, and API response. The browser itself blocks all images, videos, audio, data-URI images, and embeds.
2. **Cloudflare Worker Edge Media Blocker**
   - Rejects any request for image/video/audio file extensions (`.png`, `.jpg`, `.gif`, `.webp`, `.svg`, `.mp4`, etc.) or `image/*`, `video/*`, `audio/*` MIME types with HTTP `403`.
3. **Gemini Text-Only API Enforcement**
   - Restricts requests to an allowlist of text-only Gemini models (`gemini-2.5-flash` by default), forces `generationConfig.responseModalities = ["TEXT"]`, never sends image/file inputs, and discards any non-text response parts.
4. **Server-Side Output Stripper + DOM-Only Renderer**
   - Strips Markdown images (`![...](...)`), HTML/SVG tags, `data:image/` URIs, external URLs, and ASCII/Unicode art drawings before sending text to the browser.
   - Frontend renders text exclusively with `document.createTextNode` (never `innerHTML`), blocks pasting/dropping files or images, and runs a `MutationObserver` failsafe that immediately deletes any media element.
5. **Service Worker Media Firewall (`sw.js`)**
   - Intercepts and returns `403` for any `image`, `video`, `audio`, `object`, `embed`, or cross-origin fetch.

---

## Multi-Layered Child Safety Filtering (4 Layers)

1. **Server-Side Pre-Filter (Input Gate)** — Runs before Gemini is called. Normalizes leetspeak, invisible characters, and spaced-out letters to block 13 topic categories:
   - **Always-On Core Protections (Locked):** Images/Media Requests, Sexual & Adult Content, Self-Harm & Suicide, Graphic Violence & Weapons, Drugs/Vaping/Alcohol, Hate Speech & Bullying, Profanity, and Jailbreak/Bypass Attempts.
   - **Parent-Configurable Protections (On by default):** Personal Info (PII) Guard, Scary/Horror Content, Dating & Mature Romance, Gambling/Hacking/Cheating, Mature Politics & Crime News, plus **Custom Parent Blocked Words/Topics**.
2. **Gemini Native Safety + Hardened System Prompt** — All four Gemini harm categories (`HARASSMENT`, `HATE_SPEECH`, `SEXUALLY_EXPLICIT`, `DANGEROUS_CONTENT`) are locked to `BLOCK_LOW_AND_ABOVE`, paired with an age-calibrated system instruction (`Under 10` or `Tweens 10–13`) and optional **Homework Helper Mode**.
3. **Server-Side Post-Filter (Output Gate)** — Scans every Gemini reply against the active safety rules and custom blocklist, replacing anything borderline with a calm, kid-friendly message.
4. **PIN-Protected Parent Controls & Audit Logs** — Secured by a server-verified `PARENT_PIN` (constant-time SHA-256 comparison + HMAC-SHA256 signed settings/sessions) with Daily Message Limits, Bedtime Quiet Hours, and an exportable Chat & Blocked-Attempt Audit Log.

---

## Setup & Deployment Guide

### Step 1: Publish to GitHub (via GitHub Desktop)
1. Open **GitHub Desktop**.
2. Choose **File -> Add Local Repository...** and select:
   `C:\Users\tpott\Documents\GitHub\clean-gemini`
3. Click **Create a repository** if prompted (initialize it in place), commit the files, and click **Publish repository** (set it to **Private** or **Public** — no secrets are stored in the repo).

### Step 2: Get a Gemini API Key
1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and create a Gemini API key.

### Step 3: Deploy to Cloudflare Workers
1. Log in to the [Cloudflare Dashboard](https://dash.cloudflare.com/) -> **Workers & Pages** -> **Create** -> **Continue with GitHub**.
2. Select your `clean-gemini` repository and deploy (Cloudflare automatically reads `wrangler.jsonc` — no build command is required).
3. In your deployed Worker's **Settings -> Variables and Secrets**, add two **Secret** values:
   - `GEMINI_API_KEY`: Your Google AI Studio API key
   - `PARENT_PIN`: Your chosen Parent PIN (e.g., a 6-digit PIN or passphrase)
   - *(Optional)* `SESSION_SECRET`: A random 32+ character string for signing parent sessions/settings
4. Redeploy or save secrets — your app is immediately live and installable as a PWA on phones, tablets, and desktops!

### Step 4 (Optional): Enable Multi-Device Sync & Centralized Logs with Cloudflare D1
Without D1, parent settings are cryptographically signed per device and audit logs are stored on that device. To sync settings and view all kids' chat logs from any parent device:
1. In Cloudflare Dashboard -> **Storage & Databases -> D1 SQL Database**, create a database named `clean-gemini-db`.
2. Run the SQL in `schema.sql` inside the D1 Console (or via `wrangler d1 execute clean-gemini-db --remote --file=schema.sql`).
3. Uncomment the `d1_databases` section in `wrangler.jsonc`, paste your `database_id`, commit, and push to GitHub.
