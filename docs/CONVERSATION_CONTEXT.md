# Conversation Context & Product Decisions Memory

This document preserves the decisions, user preferences, rejected approaches, and milestone history from our local development sessions (`v1.0.0` → `v1.0.5`) so a Cloud Agent or collaborator can resume without re-asking settled questions.

---

## 1. User Preferences & Working Style
- **Language:** User communicates in Traditional Chinese / Cantonese and English; match the language used in each prompt.
- **Workflow:** Often uses `/egm-brainstorm`, `/egm-draft`, `/egm-review`, and `/egm-resolve` for structured ideation, design, and implementation.
- **Release habit:** Likes clear semantic version bumps (`v1.0.1` → `v1.0.5`+) with matching Git tags. **Standing rule:** after every update, always update both `HANDOFF.md` and `docs/CONVERSATION_CONTEXT.md`, commit, and push to GitHub (`git push origin master --tags`) unless explicitly told to hold off.
- **Hosting / Usage:** Opens `index.html` directly from local disk (`file://`) in a Chromium-based browser (Chrome/Edge/Brave) as well as via `python -m http.server 8080`.
- **GitHub Remote:** `https://github.com/ManKO1110/sysadmin-ops-desk.git` (`master` branch). Personal `workspace/` folder is strictly excluded via `.gitignore`.

---

## 2. Settled Architectural & Product Decisions

### UI & Shell
- **Liquid Glass Theme:** Dark Glass / Light Glass toggle in topbar (`localStorage` key `opsdesk_theme`, design doc at `docs/designs/liquid-glass-ui.md`).
- **Collapsible Sidebar:** `MODULES` panel collapses to a `58px` icon rail (`localStorage` key `opsdesk_sidebar_collapsed`).
- **Large Modals (`v1.0.5`):** `AppKernel.openModal(title, content, { size: 'lg' })` renders at `min(780px, 94vw)` — used for New/Edit Task, New/Edit Host, New/Edit Snippet, and Snippet Viewer.

### IT Inventory (`js/inventory.js`)
- **Custom Environments:** Persisted in `data.json` `settings.environments` (defaults: `Prod`, `UAT`, `Dev`, `Infra`), extensible via `+ Env` button in toolbar and `+` button in host modal.
- **Notes Column Hidden:** The `Notes` column is intentionally hidden from the main Inventory table to reduce clutter, but remains editable in the Add/Edit Host modal and included in CSV export.
- **Tags:** Hosts support comma-separated `tags` rendered as clickable `#tag` filter chips and matched in the main search bar.
- **Rejected — `System` Field:** Discussed adding a `System` field to hosts, then explicitly dropped by user because `Environment` + `Tags` already cover host grouping without extra column bloat.
- **Encrypted Host Passwords (`v1.0.4`):** Stored in the AES-GCM-256 Vault (`vault.secrets.hostPasswords`). Users browse hosts normally and only unlock on demand when viewing/copying/editing a password. `Export CSV` strictly excludes passwords.

### Markdown Notes & Runbooks (`js/notes.js`)
- **Notion-Style Block Editor:** Single-pane block canvas (plus `Blocks` / `Raw .md` toggle), `/` slash command palette (fixed in `v1.0.5` for `↑`/`↓`/`Enter`/`Esc`), live Markdown shortcuts (`#`, `##`, `###`, `-`, `1.`, `[]`, `>`, `---`, ```` ``` ````), drag-reorder blocks, editable pipe tables, code blocks with language selector + `Copy` button, and `Ctrl+V` screenshot capture to `assets/`.
- **Folder Tree View:** Real subdirectories inside `notes/`, collapsible tree sidebar, `+ Page` / `+ Folder`, drag-and-drop and `Move` modal to move `.md` files across folders.

### Snippets & Commands (`js/snippets.js`)
- **Storage Format:** Decided by user — standalone Markdown files with YAML-style frontmatter in `snippets/<slug>.md` (rejected `data.json` array and raw-script + `_index.json` sidecar). Dynamic backtick fence lengths prevent collisions with nested triple backticks or `---`.
- **Copy Behavior:** Decided by user — **verbatim one-click Copy only** (rejected `{{var}}` placeholder interpolation to avoid colliding with Docker `--format '{{.Names}}'`, Go templates, and Ansible).
- **Viewer Modal (`v1.0.5`):** Clicking any snippet card opens a large viewer modal with a **Formatted / Raw `.md`** toggle, **Copy**, and **Edit** button.

### Ops Utilities (`js/utilities.js`)
- 100% offline standalone module with 4 tools:
  1. **CIDR / Subnet Calculator & Splitter** (`/0`–`/32`, RFC 3021 `/31`, RFC 1918 / CGNAT / Loopback classification).
  2. **5-Field Cron Parser** (standard syntax + `JAN–DEC`/`SUN–SAT` + next 10 scheduled runs).
  3. **Cryptographic Strong Password Generator** (`crypto.getRandomValues()`, customizable length/symbols/no-ambiguous, saves last **20** passwords — encrypted inside Vault when Vault is enabled).
  4. **Zero-Dependency YAML Format Checker** (tabs, duplicate keys, missing space after `:`, unclosed quotes/brackets, dedent misalignment, block scalars).

### Encrypted Password Vault (`js/storage.js`)
- **Scope:** Decided by user — encrypts **only** `hostPasswords` and `passwordHistory` (rejected full-workspace encryption so `notes/*.md`, `snippets/*.md`, and `data.json` metadata stay readable outside the app).
- **Unlock UX:** Decided by user — browse workspace normally, prompt master password only on demand when accessing secrets, with 15-minute idle auto-lock and manual Lock / Change Master Password controls in the topbar.
- **Backward Compatibility:** Existing workspaces without a master password continue working until the user opts in via `Setup Vault`, which migrates any plaintext `passwordHistory` into encrypted storage automatically.

---

## 3. Release Timeline
- `v1.0.0` (`f74f7cb`) — Initial micro-kernel app (`index.html`, `style.css`, `storage`, `dashboard`, `tasks`, `inventory`, `notes`).
- `v1.0.1` (`d74b025`) — Notion block editor, collapsible sidebar, Dark/Light mode, `file://` support, custom environments, host tags, hidden Inventory Notes column, Notes folder tree + move.
- `cb5d8e1` — Liquid Glass UI theme + `docs/designs/liquid-glass-ui.md`.
- `82fb2b1` — Resilience hardening: module error boundaries, `ctx.onCleanup`, schema normalization, corrupt `data.json` backup recovery, unreadable-file handling, `tests/smoke-test.js`.
- `v1.0.2` (`3eb8fed`) — Snippets & Commands module (`js/snippets.js`, `snippets/*.md`).
- `v1.0.3` (`c0f3cf8`) — Ops Utilities module (`js/utilities.js`: CIDR, Cron, Strong Password Gen + 20 history, YAML Lint).
- `v1.0.4` (`e3fd3f2`) — Web Crypto AES-GCM-256 Encrypted Password Vault for host passwords & password history.
- `v1.0.5` (`29facb0`) — Larger Task/Host/Snippet modals (`modal-lg`), `/` slash menu keyboard fix (`↑`/`↓`/`Enter`/`Esc`), and Snippet full-content viewer (`Formatted` / `Raw .md` + `Edit`).
