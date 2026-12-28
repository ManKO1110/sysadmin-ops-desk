# SysAdmin Ops Desk — Project & Conversation Context

**Version:** `v1.0.8`  
**Repository:** `https://github.com/ManKO1110/sysadmin-ops-desk.git` (`master` branch, tags `v1.0.1` – `v1.0.8`)  
**Stack:** Pure HTML5, CSS3, Vanilla JavaScript (ES6+) — **zero backend, zero npm/build steps, zero external CDN dependencies (100% offline)**.

This is the single source of truth for both collaborators and Cloud Agents—combining architecture reference, module contracts, author preferences, settled/rejected product decisions, and release history (`v1.0.0` → `v1.0.8`).

---

## 1. Author Preferences & Working Style
- **Author Name (for design docs/briefs):** `Edmund KO`
- **Language:** User communicates in Traditional Chinese / Cantonese and English; match the language used in each prompt.
- **Workflow:** Frequently uses `/egm-brainstorm`, `/egm-draft`, `/egm-review`, and `/egm-resolve` for structured ideation, design, and implementation.
- **Release & Sync Habit:** Clear semantic version bumps (`v1.0.1` → `v1.0.8`+) with matching Git tags. **Standing rule:** after every update, always update `docs/CONVERSATION_CONTEXT.md`, run `node tests/smoke-test.js`, commit, and push to GitHub (`git push origin master --tags`) unless explicitly told to hold off.
- **Runtime:** Opens `index.html` directly from local disk (`file://`) in a Chromium-based browser (Chrome/Edge/Brave) as well as via `python -m http.server 8080`.
- **Workspace Privacy:** Personal `workspace/` folders are excluded via `.gitignore` and must never be committed.

---

## 2. File & Architecture Map

| File | Responsibility |
| --- | --- |
| `index.html` | App shell with full-height collapsible left sidebar (`Ops Desk` brand + clickable Workspace selector card + `MODULES` nav + footer), inset rounded main stage with 3-column grid canvas header (breadcrumb/title left; Save/Vault/Reconnect/`Connect / Switch` centered in `.topbar-center`; circular Light/Dark theme toggle right, Light default), inline offline SVG favicon, modal (`default` + `modal-lg`, `closeOnBackdrop` defaults to `false` for all modals) / toast / vault-dialog helpers, `EventBus`, and `AppKernel` micro-kernel (module error boundaries + `ctx.onCleanup` lifecycle). |
| `style.css` | Warm Paper & Forest Teal Light theme (default `:root` / `:root[data-theme="light"]`) + harmonized Dark Slate-Forest theme (`:root[data-theme="dark"]`), full-height sidebar + inset rounded main sheet layout, 3-column centered `.topbar` grid with responsive breakpoints, deep forest-teal primary CTA, dark charcoal segmented controls, warm cream callout banners, pastel dot-badge status pills, `--tok-*` syntax-highlighting token palette, `--table-stripe-bg` Notes table zebra striping, Inventory clickable/selectable rows + bulk-edit modal styling, responsive mobile slide-over drawer, and module styles. |
| `js/syntax.js` | `window.SyntaxHighlighter`: zero-dependency, single-pass, XSS-safe offline syntax highlighter (`highlight`, `normalizeLanguage`) supporting `bash`, `powershell`, `sql`, `yaml`, `json`, `nginx`, `python`, `dockerfile`, `javascript`, `markdown`, and `text`. |
| `js/storage.js` | `LocalStorageService`: `showDirectoryPicker`, IndexedDB last-handle reconnect, `data.json` read/write + serialized debounced write queue, forward/backward schema normalization & corrupt JSON backup recovery, Web Crypto AES-GCM-256 Vault (`setupVault`, `unlockVault`, `lockVault`, `changeVaultPassword`, `getHostPassword`, `setHostPassword`), recursive `notes/` CRUD + move (`listNotesTree`, `createFolder`, `deleteFolder`, `moveNote`), `snippets/` frontmatter Markdown CRUD (`listSnippets`, `readSnippetRaw`, `saveSnippet`, `deleteSnippet`), `assets/` blob writing, and ObjectURL caching/revocation. |
| `js/dashboard.js` | Overview KPIs (P1/Urgent, In Progress, Done, Inventory + 30-day expiry count), dynamic environment breakdown, expiring warranty/cert alerts, quick-launch SSH hosts, recent notes, and first-run `Load Sample Ops Data` action. |
| `js/tasks.js` | 3-column Kanban board (`Todo`, `In Progress`, `Done`), `P1`–`P4` priorities, linked hostname tags (jump to Inventory), due dates with overdue alerts, drag-and-drop, quick move buttons, and large (`modal-lg`) New/Edit Task modal. |
| `js/inventory.js` | Filterable/searchable IT asset table (checkbox select, `Hostname`, `IP Address`, `SSH User`, `SSH Port`, `OS / Model`, `Environment`, `Tags`, `Password`, `Expiry Date`, `SSH & Actions`), click-row-to-edit (with interactive-control and text-selection guards; per-row `Edit` button removed), multi-select + checkbox-gated **Bulk Edit** (`SSH User`, `SSH Port`, `OS / Model`, `Environment`, `Tags` Add/Replace/Remove, `Expiry Date`; excludes `Hostname`, `IP`, `Password`), **Duplicate** row action (opens pre-filled modal with `-copy` hostname suffix, password never auto-copied), custom environments (`+ Env`), clickable `#tag` chips & tag search, encrypted host passwords (on-demand unlock/reveal/copy), hidden `Notes` column (kept in modal + CSV), large (`modal-lg`) New/Edit Host modal, one-click `ssh://user@ip:port` launcher, `Copy SSH`, and RFC-4180 CSV export (always excludes passwords). |
| `js/notes.js` | Notion-style block Markdown editor (`Blocks` / `Raw .md` toggle), lossless 1:1 blank-line round-trip (`isSpacerBlock`) & clean unfocused empty spacing lines, smart external clipboard paste normalization (`normalizeClipboardText` + `parsePastedTextToBlocks` without firing typing-only slash/divider shortcuts), Cron/glob/dunder-safe inline Markdown rendering (`window.NotesMarkdown`), collapsible `notes/` folder tree view (displays filenames without `.md` extension while keeping full path in tooltip/disk), drag-and-drop & `Move` modal for moving `.md` files across folders, `/` slash command palette (`↑`/`↓`/`Enter`/`Esc`), live Markdown shortcuts (`#`, `##`, `###`, `-`, `1.`, `[]`, `>`, `---`, ```` ``` ````), drag-reorder blocks, editable pipe tables with alternating row shading, syntax-highlighted code blocks (focus-to-edit textarea / unfocused highlighted preview) with language selector & `Copy`, and `Ctrl+V` clipboard image capture to `assets/`. |
| `js/snippets.js` | Snippets & Commands library backed by `snippets/*.md` with frontmatter, offline syntax highlighting on snippet cards and full-content viewer modal (`Formatted` uses snippet language, `Raw .md` uses `markdown`), clickable tag bar with usage counts, language/keyword/tag search, and verbatim one-click clipboard copy. |
| `js/utilities.js` | Offline Ops Utilities: IPv4 CIDR/Subnet calculator & splitter (`/0`–`/32`), 5-field Cron parser (next 10 runs), Web Crypto strong password generator (last 20 history, encrypted when Vault is enabled), and zero-dependency YAML syntax/lint checker. |
| `tests/smoke-test.js` | Zero-dependency Node regression test suite (16 automated checks, including shell DOM contracts, version sync, centered topbar, modal backdrop guard, offline CSS integrity, Notes blank-line/paste/Cron-glob Markdown fidelity, and SyntaxHighlighter lossless/XSS-safe invariants). |
| `AGENTS.md` | Root agent bootstrap instructions automatically loaded by Local & Cloud Agents to read project rules and `docs/CONVERSATION_CONTEXT.md`. |
| `.agent/rules/project-rules.md` | Always-on workspace rules enforced automatically on every agent turn. |
| `docs/designs/` | Design documents (`liquid-glass-ui.md`, `snippets-module.md`, `v1.0.5-ux-enhancements.md`, `onenote-rich-notes.md`). |

---

## 3. Micro-Kernel Contract (Adding New Modules)
1. Create `js/my-tool.js` wrapped in `(() => { 'use strict'; ... })();`.
2. Add `<script defer src="js/my-tool.js"></script>` at the bottom of `index.html`.
3. Register via `window.AppKernel.registerModule(...)`:
   ```js
   window.AppKernel.registerModule({
     id: 'my-tool',
     title: 'My Tool',
     order: 70,
     icon: '<svg ...></svg>',
     mount(container, ctx) {
       // Always wrap EventBus, document listeners, or timers in ctx.onCleanup(...)
       ctx.onCleanup(ctx.bus.on('data:changed', () => { /* ... */ }));
     },
     onActivate(container, ctx) { /* render view */ },
     onDeactivate(container, ctx) { /* flush saves / revoke ObjectURLs */ },
     getBadge(ctx) { return null; } // optional: { text: '3', variant: 'danger' | 'warning' }
   });
   ```

### Core `EventBus` Events
- `workspace:connected` — `{ name, handle, data }`
- `storage:saving` / `storage:saved` / `storage:error`
- `tasks:updated`, `inventory:updated`, `notes:updated`, `snippets:updated`, `utilities:passwords-updated`, `data:changed`
- `vault:unlocked`, `vault:locked`
- `ui:theme-changed` (`{ theme: 'dark' | 'light' }`), `ui:sidebar-toggled` (`{ collapsed: boolean }`)

---

## 4. Settled Product Decisions & Rejected Approaches

- **UI & Shell (`v1.0.6`–`v1.0.7`):** Replaced Liquid Glass translucent blur with a warm-minimalist **Warm Paper & Forest Teal** Light theme (default when `opsdesk_theme` is unset) paired with a harmonized **Dark Slate-Forest** theme. Outer shell uses a full-height warm stone sidebar (`240px`, collapsible to `64px` icon rail via `opsdesk_sidebar_collapsed`) with an embedded clickable Workspace selector card, and an inset rounded white main stage (`border-radius: 18px`). The canvas `.topbar` uses a 3-column CSS Grid placing `Save`, `Vault`, `Reconnect`, and `Connect / Switch` centered in `.topbar-center`, with the circular theme toggle on the right. Primary actions use deep forest teal (`#155e57`), workspace switch uses soft lime (`#dcf28e`), segmented controls use dark charcoal active pills (`#181b19`), callouts use warm cream (`#fdf6e7`), and priority/environment badges use pastel dot-pills.
- **Modal Dismissal Policy (`v1.0.7`):** **All modals** default to `closeOnBackdrop: false` (clicking the backdrop does not close them, preventing accidental form loss). Users close modals via `×`, `Cancel`, or `Escape`. Even opt-in backdrop close checks that `mousedown` began on the backdrop.
- **Inventory — `Notes` Hidden, `System` Rejected, Bulk Edit & Duplicate (`v1.0.7`):** `Notes` column is hidden from the main table (kept in modal & CSV). Adding a `System` field was explicitly dropped by the user because `Environment` + `Tags` already cover host grouping. Clicking a row opens Edit Host (per-row `Edit` button removed), guarded against interactive controls and active text selections. Multi-select supports checkbox-gated bulk edit for `SSH User`, `SSH Port`, `OS / Model`, `Environment`, `Tags` (Add/Replace/Remove), and `Expiry Date` only (`Hostname`, `IP`, and `Password` intentionally excluded); header select-all targets only currently filtered visible rows. `Duplicate` opens a pre-filled Add Host modal with `-copy` appended to `hostname` and never auto-copies passwords.
- **Notes Sidebar Filename Display (`v1.0.7`):** Left sidebar (tree and search results) strips trailing `.md` from displayed names while keeping full `.md` paths in `title` tooltips, drag-and-drop payloads, and on disk.
- **Notes Alternate Lines, Table Zebra Striping & Smart Paste (`v1.0.8`):** User requested both intentional blank spacing lines (`隔行／空行`) and alternating table row background colors (`隔行底色`). Blank paragraph blocks (`isSpacerBlock`) round-trip 1:1 through `parseMarkdownToDocument` ↔ `serializeDocumentToMarkdown` (including after `# Title`, between blocks, and trailing lines) without repeating `"Type '/' for commands..."` on unfocused blank rows; `.notion-table tbody tr:nth-child(even)` renders subtle `--table-stripe-bg` shading. Pasting external text (e.g. Notepad) into `.notion-input` or `#notion-page-title` normalizes `\r\n`, BOM (`\uFEFF`), NBSP (`\u00A0`), and tabs, splits multi-line pastes into proper blocks instead of trapping newlines inside a single block, suppresses typing-only `/` slash and `---` divider shortcuts on single-line pastes, and uses single-line boundary-aware emphasis regexes so Cron expressions (`*/15 * * * *`), file globs (`/var/log/*.log`), and `snake__case` identifiers never corrupt into `<em>`/`<strong>`.
- **Offline Syntax Highlighting (`v1.0.8`):** User chose syntax highlighting across **both** `Snippets & Cmds` (cards + viewer modal in `Formatted` and `Raw .md` views) **and** `Markdown Notes` code blocks (unfocused highlighted `<pre>` preview that switches cleanly to editable `<textarea>` on click/focus). Implemented via zero-dependency, single-pass, XSS-safe `window.SyntaxHighlighter` (`js/syntax.js`) with Light & Dark `--tok-*` CSS variables and lossless plain-text invariant.
- **Snippets Format & Copy:** Standalone Markdown files with YAML-style frontmatter (`snippets/<slug>.md`, dynamic fence lengths) — rejected `data.json` array and raw-script + `_index.json` sidecar. **Verbatim one-click Copy only** — rejected `{{var}}` interpolation to avoid colliding with Docker `--format '{{.Names}}'`, Go templates, and Ansible. Viewer modal defaults to **Formatted** with a **Raw `.md`** toggle + `Edit` button.
- **Encrypted Password Vault Scope & UX:** Encrypts **only** `hostPasswords` and `passwordHistory` (`PBKDF2-SHA256` 310,000 iterations + `AES-GCM-256` in `data.json` `vault.secrets`) — rejected full-workspace encryption so `notes/*.md`, `snippets/*.md`, and host metadata remain readable outside the app. Users browse normally and unlock on demand when viewing/copying/editing secrets; auto-locks after 15 minutes idle. Existing workspaces without a master password continue working until opted in (`Setup Vault` migrates plaintext `passwordHistory` automatically). `Export CSV` never includes passwords.

---

## 5. Run, Test & Release Checklist
- **Run locally:** Double-click `index.html` from a local drive in Chrome/Edge/Brave (`file://`), or run `python -m http.server 8080` and open `http://localhost:8080`.
- **Mandatory verification:** Run `node tests/smoke-test.js` (`All 16 smoke tests passed`, exit code `0`).
- **Release steps:**
  1. If bumping version: update `APP_VERSION` & `#app-version-pill` in `index.html`, fallback `appVersion` in `js/storage.js`, and `version` in `tests/smoke-test.js`.
  2. Keep `LocalStorageService._normalizeData()` forward- and backward-compatible.
  3. Run `node tests/smoke-test.js`.
  4. Update `docs/CONVERSATION_CONTEXT.md`.
  5. Commit, tag if version bumped (`git tag -a vX.Y.Z -m "Release vX.Y.Z"`), and push (`git push origin master --tags`).

---

## 6. Release & Commit Timeline
- `v1.0.0` (`f74f7cb`) — Initial micro-kernel workspace (`index.html`, `style.css`, `storage`, `dashboard`, `tasks`, `inventory`, `notes`).
- `v1.0.1` (`d74b025`) — Notion block editor (`2b8f900`), collapsible sidebar & Dark/Light toggle (`752864a`), `file://` hardening (`e971f65`), custom environments, host tags, hidden Inventory Notes column, Notes folder tree + move.
- `cb5d8e1` — Liquid Glass UI theme + `docs/designs/liquid-glass-ui.md`.
- `82fb2b1` — Resilience hardening: module error boundaries, `ctx.onCleanup`, schema normalization, corrupt `data.json` backup recovery, unreadable-file resilience, `tests/smoke-test.js`.
- `v1.0.2` (`3eb8fed`) — Snippets & Commands module (`js/snippets.js`, `snippets/*.md`).
- `v1.0.3` (`c0f3cf8`) — Ops Utilities module (`js/utilities.js`: CIDR, Cron, Strong Password Gen + 20 history, YAML Lint).
- `v1.0.4` (`e3fd3f2`) — Web Crypto AES-GCM-256 Encrypted Password Vault for host passwords & password history.
- `v1.0.5` (`29facb0`) — Larger Task/Host/Snippet modals (`modal-lg`), `/` slash menu keyboard fix (`↑`/`↓`/`Enter`/`Esc`), and Snippet full-content viewer (`Formatted` / `Raw .md` + `Edit`).
- `v1.0.6` (`75c6999`) — Warm Paper & Forest Teal UI + Light theme redesign (full-height warm stone sidebar + workspace selector card, inset rounded white canvas, harmonized Dark Slate-Forest mode, Light theme default, offline SVG favicon, and shell/CSS smoke test check 14).
- `v1.0.7` (`2c90341`) — Centered topbar status controls (`Save`, `Vault`, `Connect / Switch`), disabled backdrop-click dismissal across all modals (`closeOnBackdrop: false` default), Inventory click-row-to-edit (removed per-row `Edit` button), Inventory multi-select + checkbox-gated bulk edit, Inventory `Duplicate` row modal (no password copy), and hidden `.md` extension in Notes left sidebar.
- `v1.0.8` — Offline single-pass `SyntaxHighlighter` (`js/syntax.js`) for Snippets & Cmds (cards + viewer modal) and Markdown Notes code blocks, lossless blank-line preservation + alternating table row shading in Markdown Notes, smart external clipboard paste normalization, and Cron/glob/dunder-safe inline Markdown rendering (16 smoke tests).
