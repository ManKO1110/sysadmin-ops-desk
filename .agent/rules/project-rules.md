---
trigger: always_on
description: Core architecture, security, portability, and release rules for SysAdmin Ops Desk.
---

# SysAdmin Ops Desk — Project Rules

Always follow these hard constraints on every change:

0. **Mandatory Session Bootstrap (Auto-Read Context)**:
   - At the start of every new conversation (both Local and Cloud Agent), automatically read `docs/CONVERSATION_CONTEXT.md` before planning or modifying code so you have full architecture, preferences, and settled/rejected decisions. Never re-ask decisions already recorded there.

1. **Zero-Backend, Zero-Build, 100% Offline**:
   - Strictly pure HTML5, CSS3, and Vanilla JavaScript (ES6+).
   - Never add Node backends, npm runtime dependencies, bundlers (Webpack/Vite), or external CDN links/fonts/icons.
   - Load scripts via classic `<script defer src="js/...">` (NOT `<script type="module">`) and never use `fetch()`/`XMLHttpRequest` for local assets so opening `index.html` directly via `file://` works on local drives as well as via `python -m http.server 8080`.

2. **Portable Workspace & Strict POSIX Relative Paths**:
   - Workspace layout inside any user-mounted folder: `data.json`, `notes/`, `snippets/`, `assets/`.
   - Never store Base64 images, `blob:` URLs, or OS-specific absolute paths (`C:\...`, `file://`) in Markdown. Save clipboard/dropped images to monthly sharded POSIX paths `assets/YYYY-MM/img_YYYYMMDD_HHMMSS_<rand4>.webp` (default WebP 0.85, or `.png` lossless when toggled; legacy flat `assets/img_...png` remains readable) and strictly reject SVG uploads.
   - Always resolve `assets/...` via `FileHandle` + ref-counted `acquireAssetUrl()`/`releaseAssetUrl()` (or `resolveAssetUrl()`) and revoke ObjectURLs via `StorageService.revokeAssetUrls()` on note switch, module deactivate, or workspace switch.
   - Never commit personal `workspace/` folders (excluded in `.gitignore`).

3. **Micro-Kernel & Lifecycle Hygiene**:
   - Register every tool module via `window.AppKernel.registerModule(...)` wrapped in an IIFE `(() => { 'use strict'; ... })();`.
   - Wrap all `EventBus` subscriptions, `document` listeners, and timers registered inside `mount(container, ctx)` with `ctx.onCleanup(...)` so switching workspaces never leaks listeners.
   - Keep `LocalStorageService._normalizeData()` forward- and backward-compatible: sanitize malformed/null records and preserve unknown top-level and per-record fields across versions.

4. **Encrypted Password Vault Security**:
   - Host passwords and generated password history (when Vault is enabled) must be encrypted via Web Crypto `PBKDF2-SHA256` (`310,000` iterations) + `AES-GCM-256` inside `data.json`'s `vault.secrets`.
   - Never write plaintext host passwords into `data.inventory` or `Export CSV`.
   - Fail closed if `crypto.subtle` is unavailable.

5. **Verification & Release Discipline**:
   - Run `node tests/smoke-test.js` after every code change and ensure all checks pass (exit code `0`) before committing.
   - When bumping versions, update `APP_VERSION` and `#app-version-pill` in `index.html`, fallback `appVersion` in `js/storage.js`, and `version` in `tests/smoke-test.js`.
   - **Mandatory Post-Update Sync (Local + GitHub)**: After every project update, ALWAYS:
     1. Run `node tests/smoke-test.js` (must exit `0`).
     2. Update `docs/CONVERSATION_CONTEXT.md` (and `README.md` if modules or workspace layout changed) to reflect the latest changes, version, and decisions.
     3. Commit all changes locally (and create an annotated tag `git tag -a vX.Y.Z -m "Release vX.Y.Z"` if version bumped).
     4. Push to GitHub (`git push origin master --tags`) so local and GitHub markdown/code stay completely in sync—unless the user explicitly asks to hold off pushing.

6. **Context Continuity**:
   - Refer to `docs/CONVERSATION_CONTEXT.md` for full architecture reference, module contracts, release history, and author preferences.
