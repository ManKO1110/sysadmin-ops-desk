# SysAdmin Ops Desk

Zero-dependency, local-first, 100% portable SysAdmin personal workspace web app built strictly with native HTML5, CSS3, and Vanilla JavaScript (ES6+).

## Features
- **Zero-Backend & Zero-Build**: Runs directly via any static HTTP server (e.g., `python -m http.server 8080`) with zero external CDN dependencies.
- **Warm Paper & Forest Teal UI (Light & Dark)**: Full-height warm stone sidebar with workspace selector card, inset rounded white main canvas, deep forest-teal primary actions, charcoal segmented controls, soft lime highlight pill, pastel dot-badge status pills, and a harmonized Dark Slate-Forest mode with `prefers-reduced-motion` support.
- **Portable File-Based Persistence (File System Access API)**: Mount any local directory to auto-initialize:
  - `data.json`: Tasks, IT inventory, settings, and schema metadata (`rev` tracking + debounced auto-save).
  - `notes/`: Individual Markdown (`.md`) runbooks and folders.
  - `snippets/`: Tagged code snippets and commands (`snippets/*.md` with frontmatter).
  - `assets/`: Clipboard-pasted & dropped screenshots stored in monthly sharded POSIX paths (`assets/YYYY-MM/img_YYYYMMDD_HHMMSS_<rand4>.webp` default WebP 0.85 or lossless `.png`, backward-compatible with flat `assets/`), SHA-256 deduplicated, with fail-closed **Clean Assets** orphan removal.
- **Modular Micro-Kernel**: `EventBus` + `AppKernel.registerModule(...)` decouples `LocalStorageService` from UI views. Drop a new `.js` file into `js/` and register it to add tools.
- **Modules**:
  - `js/syntax.js`: Zero-dependency, XSS-safe offline syntax highlighter (`bash`, `powershell`, `sql`, `yaml`, `json`, `nginx`, `python`, `dockerfile`, `javascript`, `markdown`, `text`) powering Snippets & Markdown Notes code blocks in Light & Dark themes.
  - `js/dashboard.js`: Task KPIs, 30-day warranty/cert expiry alerts, quick-launch SSH hosts, recent notes.
  - `js/tasks.js`: 3-column Kanban (`Todo`, `In Progress`, `Done`) with `P1`–`P4` priorities, linked host tags, due dates, drag-and-drop, and deep-link opening from Calendar.
  - `js/calendar.js`: Monthly Operations Calendar with a bottom-left **Mini Month** view, click-to-jump from scheduled Tasks directly into Tasks Kanban (and one-click `+ Task` on any date), toggleable IT Inventory expiry dates, built-in **Hong Kong Public Holidays (2025–2027, GovHK 1823)**, and offline RFC-5545 **`.ics` iCalendar importer** (compatible with `1823.gov.hk` public holiday feeds).
  - `js/inventory.js`: Filterable & sortable IT asset table (clickable column sorting with IPv4 numeric order, numeric SSH port, natural hostname, and empty-last expiry), click-row-to-edit, multi-select bulk edit, duplicate row, custom environments, host tags, encrypted host passwords (AES-GCM-256 vault, never exported to CSV), one-click `ssh://user@ip:port` launcher, `Copy SSH` command, and CSV export.
  - `js/accounts.js`: Encrypted Account Management module backed by the AES-GCM-256 Master Password Vault (`vault.secrets.accountPasswords`, never written to plaintext or CSV) with clickable `#tag` filter bar, sortable columns, inline password generator/reveal/copy, safe external URL launch, click-row-to-edit modal, duplicate/delete, and CSV export.
  - `js/notes.js` (+ `js/notes-schema.js`, `js/notes-codec.js`, `js/notes-islands.js`, `js/notes-media.js`, `js/notes-editor.js`): OneNote-style rich WYSIWYG editor over portable `notes/**/*.md` files (with `Rich` ↔ `Raw .md` toggle, Wide `1140px` / Full Width toggle, and standalone offline **Export HTML** with Base64 embedded images), sticky formatting ribbon (explicit Range marks, Light/Dark-safe text colors & highlights, 50-step canonical Undo/Redo), Notion-style `Tab` / `Shift+Tab` nested lists (single & multi-row, adjacent-list merge, clean list-exit & in-place `Backspace`), CJK IME-safe `/` slash command palette, isolated syntax-highlighted code islands & zebra-striped editable table islands with draggable column & overall width resizing, multi-image paste/drop (including between Numbered List items preserving continuous numbering, keyboard `Delete` removal, WebP 0.85 compression / lossless PNG toggle, SHA-256 dedup, single-click resize & alignment, double-click zoom Lightbox, 28-image LRU viewport windowing), lazy O(1) 600+ page sidebar cache, `Ctrl+P` full-text Quick Open, fail-closed **Clean Assets**, and persistent save-error banner with in-place **Re-authorize**.
  - `js/snippets.js`: Tagged code snippets & commands library (`snippets/*.md`) with offline syntax highlighting (cards + full viewer modal), language/tag/keyword filtering, and verbatim one-click copy.
  - `js/utilities.js`: Offline Ops Utilities — IPv4 CIDR/Subnet calculator & splitter, 5-field Cron parser with next 10 runs, Web Crypto strong password generator (with recent 20 history), and zero-dependency YAML format checker.
  - `js/timeoff.js`: OT & Timeoff Record tracker — logs **OT Time Earn** (calculates duration between On Duty / Off Duty including overnight shifts, with auto `-1h` meal deduction when `< 8h` and manual meal override) and **OT Time Spend** (duty off), displays live Earned / Spent / Remaining Balance KPIs in hours and days (`8h = 1 day`), month/type/keyword filters, and RFC-4180 CSV export.

## Quick Start
Open `index.html` directly in a Chromium-based browser (Chrome, Edge, Brave) from a local drive (`file:///.../index.html`), **or** serve it locally:
```bash
python -m http.server 8080
```
Then click **Connect / Switch Workspace** to mount a local folder.
