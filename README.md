# SysAdmin Ops Desk

Zero-dependency, local-first, 100% portable SysAdmin personal workspace web app built strictly with native HTML5, CSS3, and Vanilla JavaScript (ES6+).

## Features
- **Zero-Backend & Zero-Build**: Runs directly via any static HTTP server (e.g., `python -m http.server 8080`) with zero external CDN dependencies.
- **Warm Paper & Forest Teal UI (Light & Dark)**: Full-height warm stone sidebar with workspace selector card, inset rounded white main canvas, deep forest-teal primary actions, charcoal segmented controls, soft lime highlight pill, pastel dot-badge status pills, and a harmonized Dark Slate-Forest mode with `prefers-reduced-motion` support.
- **Portable File-Based Persistence (File System Access API)**: Mount any local directory to auto-initialize:
  - `data.json`: Tasks, IT inventory, settings, and schema metadata (`rev` tracking + debounced auto-save).
  - `notes/`: Individual Markdown (`.md`) runbooks and folders.
  - `snippets/`: Tagged code snippets and commands (`snippets/*.md` with frontmatter).
  - `assets/`: Clipboard-pasted PNG/JPEG/WebP/GIF images (`img_YYYYMMDD_HHMMSS.png`) referenced via strict POSIX relative paths (`assets/...`).
- **Modular Micro-Kernel**: `EventBus` + `AppKernel.registerModule(...)` decouples `LocalStorageService` from UI views. Drop a new `.js` file into `js/` and register it to add tools.
- **Modules**:
  - `js/syntax.js`: Zero-dependency, XSS-safe offline syntax highlighter (`bash`, `powershell`, `sql`, `yaml`, `json`, `nginx`, `python`, `dockerfile`, `javascript`, `markdown`, `text`) powering Snippets & Markdown Notes code blocks in Light & Dark themes.
  - `js/dashboard.js`: Task KPIs, 30-day warranty/cert expiry alerts, quick-launch SSH hosts, recent notes.
  - `js/tasks.js`: 3-column Kanban (`Todo`, `In Progress`, `Done`) with `P1`–`P4` priorities, linked host tags, due dates, and drag-and-drop.
  - `js/inventory.js`: Filterable IT asset table with click-row-to-edit, multi-select bulk edit, duplicate row, custom environments, host tags, encrypted host passwords (AES-GCM-256 vault, never exported to CSV), one-click `ssh://user@ip:port` launcher, `Copy SSH` command, and CSV export.
  - `js/notes.js`: Notion-style Markdown block editor with lossless blank-line preservation, alternating table row shading, smart external clipboard paste normalization (Cron/glob-safe inline rendering), folder tree view, drag-and-drop file move, `Ctrl+V` clipboard image capture to `assets/`, ObjectURL lifecycle cleanup, and syntax-highlighted code blocks with copy buttons.
  - `js/snippets.js`: Tagged code snippets & commands library (`snippets/*.md`) with offline syntax highlighting (cards + full viewer modal), language/tag/keyword filtering, and verbatim one-click copy.
  - `js/utilities.js`: Offline Ops Utilities — IPv4 CIDR/Subnet calculator & splitter, 5-field Cron parser with next 10 runs, Web Crypto strong password generator (with recent 20 history), and zero-dependency YAML format checker.

## Quick Start
Open `index.html` directly in a Chromium-based browser (Chrome, Edge, Brave) from a local drive (`file:///.../index.html`), **or** serve it locally:
```bash
python -m http.server 8080
```
Then click **Connect / Switch Workspace** to mount a local folder.
