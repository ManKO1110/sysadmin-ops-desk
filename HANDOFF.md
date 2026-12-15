# SysAdmin Ops Desk — Project Handoff Guide

**Version:** `v1.0.5`  
**Repository:** `https://github.com/ManKO1110/sysadmin-ops-desk.git` (branch `master`, tags `v1.0.1` – `v1.0.5`)  
**Stack:** Pure HTML5, CSS3, Vanilla JavaScript (ES6+) — **zero backend, zero npm/build steps, zero external CDN dependencies (100% offline)**.

---

## 1. Project Goal & Hard Constraints
Anyone maintaining or extending this project must preserve these core rules:
1. **Zero-Build & 100% Offline**: No Node backend, no Webpack/Vite/React, no external CDN fonts/icons/libraries. Scripts load via classic `<script defer src="js/...">` (not ES modules) so the app works both when opening `index.html` directly from local disk (`file:///.../index.html`) and via `python -m http.server 8080`.
2. **100% Portable File-Based Workspace (File System Access API)**:
   - Uses `window.showDirectoryPicker({ mode: 'readwrite' })` (requires Chromium-based browser: Chrome, Edge, or Brave on a local drive or `localhost`/HTTPS).
   - Auto-initializes inside any user-chosen folder:
     - `data.json` — Structured data (`meta`, `settings`, `tasks`, `inventory`, `passwordHistory`, `vault`) with serialized debounced auto-save.
     - `notes/` — Portable Markdown (`.md`) runbooks and nested subdirectories.
     - `snippets/` — Standalone Markdown files with YAML-style frontmatter (`snippets/*.md`) for reusable commands & code snippets.
     - `assets/` — Clipboard-pasted images (`img_YYYYMMDD_HHMMSS.png`).
3. **Strict POSIX Relative Paths & No Base64**:
   - Never store Base64 images or OS-specific absolute paths (`C:\...`) in Markdown.
   - Always save pasted blobs to `assets/` and insert `assets/img_YYYYMMDD_HHMMSS.png`.
   - Resolve images dynamically via `FileHandle` + `URL.createObjectURL()` and call `StorageService.revokeAssetUrls()` on note switch / module deactivate / workspace switch.
4. **Encrypted Password Vault & Privacy**:
   - Host passwords and generated password history are protected with Web Crypto **PBKDF2-SHA256** (`310,000` iterations, 16-byte random salt) + **AES-GCM-256** (12-byte random IV per write) inside `data.json`'s `vault.secrets` payload.
   - `tasks`, `inventory` metadata, `notes/*.md`, `snippets/*.md`, and `assets/` remain directly readable and portable.
   - `saveHost()` strips any plaintext `password` field; `Export CSV` strictly excludes host passwords.
   - Vault auto-locks after 15 minutes of inactivity and on workspace switch. There is no password reset/recovery in offline mode.
   - Personal `workspace/` folders are ignored via `.gitignore` and must never be committed to Git.

---

## 2. File & Architecture Map

| File | Responsibility |
| --- | --- |
| `index.html` | App shell, top status/sync bar, Vault status button (`Setup Vault` / `Vault Locked` / `Vault Unlocked`), collapsible `MODULES` sidebar, Dark/Light Liquid Glass theme toggle, modal/toast/vault-dialog helpers, `EventBus`, and `AppKernel` micro-kernel (with module error boundaries and `ctx.onCleanup` lifecycle). |
| `style.css` | Dark Glass / Light Glass theme CSS variables (`:root` and `:root[data-theme="light"]`), responsive layout, Kanban, Inventory table, collapsible sidebar, Notion-style block editor + folder tree, Snippets cards, and Ops Utilities styling. |
| `js/storage.js` | `LocalStorageService`: `showDirectoryPicker`, IndexedDB last-handle reconnect, `data.json` read/write + serialized write queue, schema normalization & corrupt JSON backup recovery, Web Crypto AES-GCM-256 Vault (`setupVault`, `unlockVault`, `lockVault`, `changeVaultPassword`, `getHostPassword`, `setHostPassword`), recursive `notes/` folder/file CRUD (`listNotesTree`, `createFolder`, `deleteFolder`, `moveNote`), `snippets/` frontmatter Markdown CRUD (`listSnippets`, `saveSnippet`, `deleteSnippet`), `assets/` blob writing, and ObjectURL caching/revocation. |
| `js/dashboard.js` | Overview KPIs (P1/Urgent, In Progress, Done, Inventory + 30-day expiry count), dynamic environment breakdown, expiring warranty/cert alerts, quick-launch SSH hosts, recent notes, and first-run `Load Sample Ops Data` action. |
| `js/tasks.js` | 3-column Kanban board (`Todo`, `In Progress`, `Done`), `P1`–`P4` priorities, linked hostname tags (jump to Inventory), due dates with overdue alerts, drag-and-drop + quick move buttons. |
| `js/inventory.js` | Filterable/searchable IT asset table (`Hostname`, `IP Address`, `SSH User`, `SSH Port`, `OS / Model`, `Environment`, `Tags`, `Password`, `Expiry Date`, `SSH & Actions`), custom environments (`+ Env`), clickable `#tag` chips & tag search, encrypted host passwords (on-demand unlock/reveal/copy), hidden `Notes` column (kept in modal + CSV export), one-click `ssh://user@ip:port` launcher, `Copy SSH`, and RFC-4180 CSV export (always excludes passwords). |
| `js/notes.js` | Notion-style block Markdown editor (`Blocks` / `Raw .md` toggle), collapsible `notes/` folder tree view, drag-and-drop & `Move` modal for moving `.md` files across folders, `/` slash command menu, live Markdown shortcuts (`#`, `##`, `###`, `-`, `1.`, `[]`, `>`, `---`, ```` ``` ````), drag-reorder blocks, editable pipe tables, code blocks with language selector & `Copy` button, and `Ctrl+V` clipboard image capture to `assets/`. |
| `js/snippets.js` | Snippets & Commands library backed by `snippets/*.md` with frontmatter, clickable tag filter bar with usage counts, language/keyword/tag search, and verbatim one-click clipboard copy. |
| `js/utilities.js` | Offline Ops Utilities module: IPv4 CIDR/Subnet calculator & splitter (`/0`–`/32`), 5-field Cron parser (next 10 runs), Web Crypto strong password generator (recent 20 history, encrypted when vault is enabled), and zero-dependency YAML syntax/lint checker. |
| `tests/smoke-test.js` | Zero-dependency Node regression test suite (13 automated checks covering syntax, fresh init, legacy `v1.0.0` migration, future `v2.0.0` field preservation, corrupt JSON recovery, notes tree/move + unreadable file handling, assets ObjectURL cleanup, snippets frontmatter CRUD, CIDR, Cron, Password generator + 20-item cap, YAML validator, and AES-GCM Vault lifecycle/rekey). |
| `docs/designs/liquid-glass-ui.md` | UI design document for the Liquid Glass theme. |
| `docs/designs/snippets-module.md` | Approved design document for the Snippets & Commands module. |

---

## 3. Micro-Kernel Contract (How to Add New Modules)
To add a new SysAdmin tool:
1. Create a single file `js/my-tool.js` wrapped in an IIFE `(() => { 'use strict'; ... })();`.
2. Add `<script defer src="js/my-tool.js"></script>` at the bottom of `index.html`.
3. Register with `window.AppKernel.registerModule(...)`:
   ```js
   window.AppKernel.registerModule({
     id: 'my-tool',
     title: 'My Tool',
     order: 70,
     icon: '<svg ...></svg>',
     mount(container, ctx) {
       // Always wrap EventBus or document listeners in ctx.onCleanup(...)
       // so switching workspaces never leaks listeners:
       ctx.onCleanup(ctx.bus.on('data:changed', () => { /* ... */ }));
     },
     onActivate(container, ctx) { /* render view */ },
     onDeactivate(container, ctx) { /* pause timers / revoke URLs */ },
     getBadge(ctx) { return null; } // optional: { text: '3', variant: 'danger' | 'warning' }
   });
   ```

### Core `EventBus` Events
- `workspace:connected` — `{ name, handle, data }`
- `storage:saving` — `{ reason, timestamp }`
- `storage:saved` — `{ timestamp, meta }`
- `storage:error` — `{ error, context }`
- `tasks:updated`, `inventory:updated`, `notes:updated`, `snippets:updated`, `utilities:passwords-updated`, `data:changed`
- `vault:unlocked`, `vault:locked`
- `ui:theme-changed` — `{ theme: 'dark' | 'light' }`
- `ui:sidebar-toggled` — `{ collapsed: boolean }`

---

## 4. Development & Verification Workflow

### Run Locally
- **Direct file open:** Double-click `index.html` in Chrome, Edge, or Brave from a local drive (`C:\...`, not a network UNC share).
- **Or static HTTP server:**
  ```bash
  python -m http.server 8080
  ```
  Then open `http://localhost:8080`.

### Mandatory Verification Before Every Commit / Release
Run the automated smoke test suite (requires only Node.js, zero packages):
```bash
node tests/smoke-test.js
```
Expected result: `All 13 smoke tests passed.`

### Version Bump & Post-Update Checklist
After every update (or when releasing a new version, e.g. `v1.0.6`):
1. Update `APP_VERSION` and `#app-version-pill` in `index.html`, fallback `appVersion` in `js/storage.js`, and `version` in `tests/smoke-test.js` (if version bumped).
2. Keep `js/storage.js` `_normalizeData()` backwards- and forwards-compatible (never strip unknown top-level or per-record keys).
3. Run `node tests/smoke-test.js` and ensure all checks pass.
4. Update **both** `HANDOFF.md` and `docs/CONVERSATION_CONTEXT.md`.
5. Commit, tag if version bumped (`git tag -a v1.0.6 -m "Release v1.0.6"`), and push (`git push origin master --tags`).

---

## 5. Release & Commit History
- `f74f7cb` (`v1.0.0`) — Initial micro-kernel workspace (`index.html`, `style.css`, `storage`, `dashboard`, `tasks`, `inventory`, `notes`).
- `2b8f900` — Rewrote Markdown Notes into a Notion-style block editor with `/` commands, Markdown shortcuts, editable tables, and `Raw .md` toggle.
- `752864a` — Added collapsible/expandable `MODULES` sidebar and Dark/Light theme toggle.
- `e971f65` — Hardened `file://` direct-open compatibility (`history.replaceState` fallback).
- `d74b025` (`v1.0.1`) — Added custom Inventory environments, host tags + tag search, hid `Notes` column from table, and added Notes folder tree view + drag-and-drop / modal file moving.
- `cb5d8e1` — Applied Liquid Glass UI theme and added `docs/designs/liquid-glass-ui.md`.
- `82fb2b1` — Added `AppKernel` module error boundaries, `ctx.onCleanup` listener disposal, schema normalization + corrupt `data.json` backup recovery, unreadable-note resilience, and `tests/smoke-test.js`.
- `3eb8fed` (`v1.0.2`) — Added **Snippets & Commands** module (`js/snippets.js`) backed by `snippets/*.md` with frontmatter, tag filter bar, and verbatim one-click copy.
- `c0f3cf8` (`v1.0.3`) — Added **Ops Utilities** module (`js/utilities.js`): CIDR/Subnet calculator & splitter, 5-field Cron parser (next 10 runs), Web Crypto strong password generator (last 20 history), and YAML format checker.
- `e3fd3f2` (`v1.0.4`) — Added Web Crypto **Encrypted Password Vault** (`PBKDF2-SHA256` + `AES-GCM-256`) for Inventory host passwords and Ops Utilities generated password history, with on-demand unlock, 15-minute idle auto-lock, password rotation, and CSV password exclusion.
- `v1.0.5` — Expanded New/Edit Task & New/Edit Host modal sizes (`modal-lg`), fixed `/` slash command menu keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`) in Markdown Notes, and added click-to-view full `.md` Snippet modal (`Formatted` / `Raw .md` toggle + `Copy` + `Edit`).
