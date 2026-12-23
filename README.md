# Clean AI (Part of Clean Studio)

A **strictly text-only, kid-safe AI learning assistant** hosted on **Cloudflare Workers** and built with the Gemini API. Part of the **Clean Studio** family of zero-media, family-safe apps alongside **Clean Music** and **Clean Browser**.

---

## Clean Studio Brand Family

| App | Monogram | Color | Purpose |
|---|---|---|---|
| **Clean Studio** | `CS` | Slate `#0f172a` | Shared launcher hub & installable suite PWA |
| **Clean AI** | `CA` | Deep Violet `#6d28d9` | Text-only, kid-safe AI assistant (this repo) |
| **Clean Music** | `CM` | Emerald `#15803d` | Audio-only Spotify & clean podcasts (zero album art) |
| **Clean Browser** | `CB` | Royal Blue `#1d4ed8` | Zero-media, ad-stripped, profanity-blocked browser |

---

## Key Protections

- **Zero Images Inside the App & Chat (5 Layers):** Strict CSP (`img-src 'self'; media-src 'none'; frame-src 'none'; object-src 'none'`), Cloudflare Worker + Service Worker allowlisting **only** the two static `CA` launcher PNGs (`/icons/icon-192.png` & `/icons/icon-512.png`) while returning `403` for all other images/media, text-only AI API (`responseModalities: ["TEXT"]`), output image/URL/HTML/SVG/ASCII-art stripping, and a DOM `MutationObserver` failsafe.
- **Multi-Layer Child Safety (4 Layers):** 13 safety categories (8 permanently locked core protections + 5 parent-configurable categories), custom blocked words, age presets (`Under 10` / `Tweens 10–13`), Homework Helper Mode, Daily Inquiry Limit with 10-left & out-of-inquiries notices, Bedtime Quiet Hours, and a PIN-locked Parent Dashboard synced via Cloudflare D1 (`clean-gemini-db`).

---

## Cloudflare Secrets

Set in **Cloudflare Dashboard → Workers & Pages → `clean-gemini` → Settings → Variables and Secrets**:
- `GEMINI_API_KEY` — Google AI Studio API key
- `PARENT_PIN` — Parent PIN to unlock Parent Controls & Audit Logs
- *(Optional)* `SESSION_SECRET` — Random secret for signing parent sessions

*(Note: The underlying Cloudflare Worker name remains `clean-gemini` so existing secrets, D1 database bindings, and GitHub auto-deploys continue working without re-entry. You can attach a custom subdomain such as `ai.yourdomain.com` anytime via Cloudflare Custom Domains.)*
