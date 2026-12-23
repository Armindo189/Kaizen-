# Security Summary

This security review covers the **KAIZÉN DERIV PRO BOT v1.0.0 LITE** web release architecture across the Express backend (`server.ts`, `server/routes.ts`), SQLite persistence, and browser client (`index.html`, `/public/*.js`).

## Trust Boundaries & Authentication
- **Session & Token Isolation**: Authenticated sessions use HMAC-signed `HttpOnly` cookies (`SameSite=Lax`, `Secure` in production HTTPS) backed by SQLite session records. Third-party Deriv Personal Access Tokens (PATs) are encrypted server-side with AES-256-GCM before database persistence (`TOKEN_ENCRYPTION_KEY` / server secret derivation) and never returned in raw plaintext to the client after binding.
- **Role & Feature Access Controls**: Privileged operations such as admin reporting and admin management require verified admin session tokens (`ADMIN_ACCESS_CODE`). Email OTP login fails closed with HTTP `503` in production when `SMTP_*` / `RESEND_API_KEY` credentials are not configured, preventing unverified OTP bypass outside development.
- **No Client-Side AI Secrets**: Gemini API requests are strictly proxied through backend `/api/ai/*` endpoints (`server.ts`). No `GEMINI_API_KEY` or server credentials exist in `dist/`, `index.html`, or `/public/*.js` (verified across 20 compiled bundle artifacts).

## Hardening Applied in v1.0.0 LITE
1. **Production Entry Point Reliability**: Defined ESM `__dirname` via `fileURLToPath(import.meta.url)` in `server.ts` so production startup (`NODE_ENV=production tsx server.ts`) resolves `dist/` cleanly without `ReferenceError`.
2. **Removed Wildcard CORS & Sensitive File Exposure**: Removed `Access-Control-Allow-Origin: *` from `/api/ai/ask` and `/api/deriv*`. Added explicit `403` blockers for sensitive paths (`/.env*`, `/.git*`, `/.backup*`, `/data*`, `/server*`, `/supabase*`, `/node_modules*`, `/package.json`, `/tsconfig.json`, `/bun.lock`, `/walkthrough.md`, `/test-parceled.js`, `/0026*`, `/win*`, `*.sqlite*`).
3. **HTTP Security & Cache Headers**: Disabled `X-Powered-By`, enforced `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`. Enforced `Cache-Control: no-store` on HTML, `/api/version`, `/version.json`, and `/sw.js`, while keeping `immutable` caching for hashed `/assets/*`.
4. **AI Key Laziness & Abuse Protection**: Replaced eager Gemini SDK initialization with lazy `getAiClient()`, added an authenticated per-user/per-IP `aiRateLimiter` (25 req/min returning HTTP `429 AI_RATE_LIMITED`), and structured error classification (`503 AI_NOT_CONFIGURED` when key is absent in external environments).
5. **Safe Default State & Zero-Interruption Updates**: Enforced `mode: 'simulado'` and `running: false` defaults on cold start. `AppUpdateManager` inspects all trading engines (`state`, `MultiRealEngine`, `KaizenEngine`, `AccumulatorsEngine`, `TurbosEngine`) and defers Service Worker swaps or page reloads whenever any real-money operation is active.
6. **Dependency Audit Note**: Transitive `@grpc/grpc-js` / `protobufjs` packages used exclusively via `firebase-admin` token verification are not exposed directly to unauthenticated protobuf parsing endpoints; keeping `firebase-admin` updated during routine maintenance is recommended.

---

## PoC Verification

All verification checks below were executed directly against the production build (`npm run build` -> `dist/`) and production Express server (`NODE_ENV=production tsx server.ts`):

- **Build & Type Check**:
  - `vite build`: succeeded cleanly, producing 20 files in `dist/`.
  - `tsc --noEmit`: succeeded with 0 errors.
- **Test A — Production Serving, Cache Headers, Blockers & Client JS Parsing**:
  - `GET /` returned HTTP `200` with `Cache-Control: no-store, no-cache, must-revalidate` and `X-Content-Type-Options: nosniff`.
  - Sensitive files (`/.env`, `/server.ts`, `/server/routes.ts`, `/package.json`, `/.git/HEAD`, `/data/app.sqlite`, `/walkthrough.md`, `/tsconfig.json`, `/.backup_pre_lite_v1/index.html`) all returned HTTP `403`.
  - Unknown `/api/*` paths returned JSON HTTP `404`.
  - Syntax validation passed on all 16 files in `/public/*.js` and 2 inline `<script>` blocks extracted from `dist/index.html`.
- **Test B — AI Proxy Auth, Missing-Key Safety, CORS Removal & Rate Limiting**:
  - Unauthenticated `POST /api/ai/ask` returned HTTP `401`.
  - Authenticated `POST /api/ai/ask` with unset `GEMINI_API_KEY` returned structured HTTP `503 AI_NOT_CONFIGURED` with zero wildcard `Access-Control-Allow-Origin` header and no server crash.
  - Burst testing triggered HTTP `429 AI_RATE_LIMITED`.
- **Test C — Auth Capabilities, Fail-Closed OTP & Workspace Persistence**:
  - Production Email OTP request without mail provider returned HTTP `503`.
  - Authenticated admin login and user workspace `PUT` / `GET` roundtrip preserved `schemaVersion: 1` inside preferences.
- **Test D — Live Deriv Public Market Data Feed**:
  - Live WebSocket subscription to `wss://api.derivws.com/trading/v1/options/ws/public?app_id=34oICqNQwphlr6RAwqcAL` for `1HZ100V` received live tick (`quote=1927.21`, `epoch=1795981249`).
- **Test E — Data Migration, Backup/Restore, Rollback & Real-Trade Update Guard**:
  - Simulated legacy v0 workspace (`deriv_pro_single_v3`) in Node `vm`: auto-migrated cleanly to `schemaVersion: 1` while preserving strategies and stake, created `dpb_pre_migration_backup_v1`, verified `rollbackLastMigration()` restoration back to v0, verified `exportBackupPayload()` / `importBackupJson()` roundtrip, and verified `AppUpdateManager.isAnyRealOperationActive()` blocks updates when `state` or `KaizenEngine` is in `real` active state while allowing them in `simulado`.
- **Bundle Secret Scan**:
  - Scanned all 20 generated files in `dist/`; confirmed `0` Deriv PATs (`pat_*`) and `0` `GEMINI_API_KEY` values embedded.
