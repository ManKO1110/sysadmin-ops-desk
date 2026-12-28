# OneNote-Style Rich Notes & 205 MB Media Architecture

*   **Author:** Edmund KO
*   **Status:** Proposed
*   **Date:** 2026-12-28

--------------------------------------------------------------------------------

## Overview

SysAdmin Ops Desk is a 100% offline, zero-dependency, local-first workspace running directly in Chromium-based browsers via the File System Access API. Its current Notes module (`js/notes.js`, 2,653 lines) implements a per-block `<textarea>` Markdown editor that becomes sluggish on long documents, stalls during auto-save as page counts grow, spikes browser RAM when pages hold many screenshots, and limits pasted images to fixed 480px-tall cards with no resizing or zoom.

This design replaces the current block-textarea Notes editor with a fast, single-column OneNote-style rich-text WYSIWYG editor built on a single canonical `notes/**/*.md` file format (standard GitHub-Flavored Markdown plus a strict semantic inline-HTML allowlist). It preserves the `/` slash command palette, Markdown typing shortcuts, and isolated syntax-highlighted code blocks while re-architecting file I/O, image compression/windowing, clipboard sanitization, and sidebar indexing to support a ~205 MB, multi-hundred-page heavy-screenshot notebook.

## The Problem

A SysAdmin migrating or operating a OneNote-scale knowledge base (~205 MB total size, 300–800 pages across nested folders, 500–2,000 screenshots, and 20–50 screenshots on long incident runbooks) hits four compounding failures in the `v1.0.8` Notes module:

1.  **Editing and Auto-Save Lag:**
    *   Every keystroke runs `updateEditorStatus()` twice (directly and via `markDirty()`), serializing the entire document to Markdown just to count words, while forcing synchronous `scrollHeight` layout reflows.
    *   Every structural edit (`Enter`, `Backspace` merge, block conversion, paste, table edit, image insert) wipes and recreates the entire `#notion-blocks-list` DOM (`listEl.innerHTML = ''`), causing scroll jumps, image flicker, and repeated syntax-highlighting work.
    *   Every 450 ms typing pause triggers `flushEditorSave()` → `refreshNoteList()` → `storage.listNotesTree()`, which serially calls `handle.getFile()` on every `.md` file in `notes/` (0.3–1.8 s on local SSDs and 3–12 s on synced folders at 600 pages) and rebuilds the sidebar DOM, resetting scroll position.
2.  **Unusable Screenshot Workflows and Memory Exhaustion:**
    *   All `img[data-asset-src]` elements on a page are resolved eagerly in one `Promise.all` batch. Forty 2560×1440–4K screenshots decode into 600 MB–1.3 GB of RGBA bitmaps in memory, causing scroll jank or tab crashes.
    *   Pasted screenshots are trapped in bordered 480px-max-height cards with permanent `assets/...` footer clutter, no drag-to-resize, no alignment, no full-screen zoom (Lightbox), no drag-and-drop file import, and no multi-image paste (the paste loop breaks after the first image).
    *   Saving large uncompressed PNGs shares a single `_writeChain` with `data.json` and note writes, probes flat `assets/` filenames sequentially outside the write lock (causing multi-paste collisions), and offers no compression or orphan-asset maintenance.
3.  **Per-Block Editing Friction vs. OneNote Expectations:**
    *   Because each paragraph lives in a separate `<textarea>`, users cannot drag-select text across paragraphs, delete/copy multi-block ranges, use document-wide `Ctrl+Z` / `Ctrl+Y` undo, or apply OneNote-style text colors and highlights that stay readable across Light and Dark themes.
    *   No `isComposing` guard protects Traditional Chinese / Cantonese IMEs (Cangjie, Quick, Bopomofo, Jyutping) from triggering `/` or Markdown shortcuts mid-composition.
4.  **Large-Notebook Navigation and Data-Safety Gaps:**
    *   The fixed 248px sidebar clips nested folder names, resets all folders to expanded on reload, and searches filenames only—making 300–800 pages hard to find.
    *   Switching notes while an image is saving inserts the image into the wrong note, failed saves do not show persistent recovery controls, and introducing rich HTML paste creates an XSS-to-Vault exfiltration risk unless strictly sanitized.

**Proposed Solution:** Deliver a single-release modular rewrite of the Notes editor and workspace media/indexing layer: a constrained `contenteditable` single-column editor with a sticky OneNote-style formatting ribbon, `/` slash menu, IME-safe Markdown shortcuts, isolated code-block and image islands, viewport-windowed lazy image loading with default background WebP compression and monthly `assets/YYYY-MM/` sharding, an in-memory cached note tree with IndexedDB full-text search, and strict paste/load HTML sanitization over the existing `notes/**/*.md` format.

## Goals

*   **Performance at 205 MB / 600+ Page Scale:**
    *   Keystroke processing latency **< 8 ms** on long notes.
    *   Page switch to interactive **< 120 ms**.
    *   Screenshot paste/drop to visible placeholder **< 50 ms** (non-blocking background write/compression).
    *   Active decoded image RAM per open page bounded to **< 250 MB** via viewport windowing (~25–30 image LRU cap).
    *   Sidebar update on auto-save **< 10 ms** (in-memory single-entry metadata patch, zero full-directory rescan).
*   **OneNote-Style Rich Editing + Markdown Ergonomics:**
    *   Single-column WYSIWYG flow with free cross-paragraph selection, 50-step snapshot Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), and a compact sticky top formatting ribbon (headings, bold, italic, underline, strikethrough, inline code, theme-safe text & highlight colors, lists, checklists, tables, code block, callout, insert image).
    *   Preserve `/` slash command palette (`↑`/`↓`/`Enter`/`Esc`, auto-dismissing on non-matching paths like `/etc/nginx`) and live Markdown typing shortcuts (`# `, `## `, `### `, `- `, `1. `, `[] `, `> `, `---`, ```` ``` ````), strictly gated against CJK IME composition (`!e.isComposing`).
    *   Keep SysAdmin code blocks isolated (`contenteditable="false"`), syntax-highlighted via `js/syntax.js`, and verbatim-copyable.
*   **First-Class Screenshot & Media Pipeline:**
    *   Clean frameless image rendering; single-click selects image (corner drag-resize handle clamped to page width + compact floating toolbar for preset sizes, alignment, caption, copy image blob, zoom, remove); double-click opens full-screen Lightbox zoom.
    *   Support multi-image `Ctrl+V` paste, drag-and-drop image files, and `/` or toolbar file picker; resolve clipboard format conflicts (Excel HTML tables vs. Snipping Tool images).
    *   Default background WebP compression (~0.85 quality, max 2560px via `file://`-safe `OffscreenCanvas` Blob-URL worker) with a lossless PNG toggle, SHA-256 paste deduplication, and monthly `assets/YYYY-MM/` sharding (backward-compatible with existing flat `assets/`).
    *   Keep `assets/` strictly append-only during editing and provide a manual **"Clean Unused Assets"** scan-and-confirm maintenance tool.
*   **100% Portable `.md` Compatibility & Security Invariants:**
    *   Maintain `notes/**/*.md` as the sole canonical on-disk format with zero breaking changes to existing `v1.0.8` Markdown notes (preserving blank spacing lines, Cron/glob inline safety, tables, fenced code, and `Raw .md` mode).
    *   Block XSS on both paste and load (protecting unlocked Password Vault secrets in heap) and block `image/svg+xml` ingestion.
    *   Guarantee `blob:`, `data:image/`, and OS-specific paths (`C:\`, `file://`) are never persisted to disk.
    *   Prevent silent data loss via session-scoped async image uploads, persistent save-error recovery banner (`Retry` / `Re-authorize` / `Download .md`), and `beforeunload` dirty/upload guard.
*   **Large-Notebook Navigation & Maintainability:**
    *   Add resizable sidebar, persisted folder collapse state, folder counts, Collapse-All / Reveal-Active-Page, `Ctrl+P` quick-open, and IndexedDB-cached full-text search across `notes/**/*.md`.
    *   Decompose `js/notes.js` into 6 classic `<script defer>` files (`file://`-safe, zero external dependencies) with automated regression tests in `tests/smoke-test.js`.

## Non-Goals

*   **Infinite 2D Free-Form Canvas & Ink Drawing:** Arbitrary `(x, y)` overlapping floating text boxes and stylus/freehand drawing are explicitly excluded (rejected by author).
*   **Alternative or Dual On-Disk Note Formats:** Storing notes as `.html`-only, dual `.md`+`.html`, or proprietary `.json` is explicitly excluded.
*   **Automatic Deletion of `assets/` Files on Edit/Delete:** Removing an image from a note or deleting a note will never automatically delete files from `assets/` (protects Undo and cross-note shared images).
*   **Direct Binary `.one` File Parsing:** Importing proprietary Microsoft OneNote `.one` / `.onepkg` binary files is out of scope; migration happens via clipboard paste or Markdown import.
*   **External Dependencies or Build Tooling:** Adding npm packages, third-party WYSIWYG frameworks (ProseMirror, TipTap, Quill, Slate), bundlers, or external CDN links violates project rules and is excluded.

## Open Questions

*   *Resolved in Technical Plan:* WebP compression uses progressive fallback (`OffscreenCanvas` Blob-URL Worker → main-thread `<canvas>.toBlob('image/webp', 0.85)` → original PNG if WebP encoding is unsupported).
*   *Resolved in Technical Plan:* IndexedDB full-text indexing runs in idle background slices (20 files per slice) after mount; search and `Ctrl+P` immediately match cached filenames/paths while body indexing finishes.

## Critical User Journeys (CUJs)

### CUJ 1: Fast Runbook Authoring with OneNote Formatting, Slash Menu & CJK IME

*   **Given:** A mounted workspace containing 500+ `.md` notes across nested folders and an open runbook note in Light or Dark mode.
*   **When:** The user types continuously in Traditional Chinese (Cangjie/Quick/Pinyin IME) and English, types `/code` to insert a Bash block, types `# ` and `- ` shortcuts, applies a warning highlight and text color from the top formatting ribbon, selects across two paragraphs to copy/delete, and presses `Ctrl+Z` to undo.
*   **Then:** Typing stays under 8 ms per keystroke with zero DOM flashes or sidebar scroll resets; IME `Space`/`Enter`/`↑`/`↓` never falsely trigger `/` or Markdown shortcuts; typing `/etc/nginx/nginx.conf` dismisses the slash palette cleanly; code block stays syntax-highlighted and verbatim-copyable; highlights remain readable after toggling Light ↔ Dark mode; `Ctrl+Z` restores the cross-paragraph edit; auto-save updates only the active note entry in the sidebar without rescanning `notes/`.

### CUJ 2: Heavy Screenshot Paste, Resize, Lightbox & Memory-Bounded Reading

*   **Given:** A long troubleshooting runbook that will hold 30+ high-resolution screenshots (~205 MB workspace total).
*   **When:** The user pastes 3 screenshots via `Ctrl+V` or drags image files onto the page (with default WebP compression enabled), clicks an image to drag-resize it to 520px and center-align it, double-clicks to zoom full-screen in the Lightbox, switches to another note while a paste is still saving, and scrolls rapidly down a 40-image note.
*   **Then:** Placeholders appear in under 50 ms; all 3 images save uniquely into `assets/YYYY-MM/` as WebP (or deduplicate if identical SHA-256) without blocking note saves; switching notes mid-upload does not inject images into the newly opened note; the `.md` file on disk stores only `assets/...` paths with width/alignment metadata (never `blob:` or `data:`); scrolling loads nearby images via `IntersectionObserver` and evicts distant bitmaps past the LRU cap so decoded RAM stays under 250 MB with zero vertical scroll jump.

### CUJ 3: Safe External Paste (Excel, Notepad, Web/Outlook, OneNote)

*   **Given:** An open note and an unlocked Password Vault holding encrypted host credentials in memory.
*   **When:** The user pastes (a) an Excel range containing both HTML `<table>` and fallback `image/png`, (b) multi-line Notepad text with Cron expressions (`*/15 * * * *`) and file globs (`/var/log/*.log`), (c) a web/Outlook snippet containing `<script>`, `<img onerror=...>`, `<svg>`, `javascript:` links, and fixed white/black inline CSS, and (d) OneNote content referencing blocked `file:///C:/...` images.
*   **Then:** Excel pastes as an editable table (not a screenshot); Notepad text preserves blank lines without corrupting Cron/globs; all XSS payloads and raw `style=` attributes are stripped on paste and load so Vault secrets remain isolated and Dark Mode stays legible; OneNote `file://` image references trigger a clear user warning instead of saving broken paths.

### CUJ 4: 205 MB Library Navigation, Full-Text Search & Orphan Asset Cleanup

*   **Given:** A workspace with 600 notes in nested folders and accumulated unused screenshots in `assets/` after months of edits.
*   **When:** The user collapses folders and reloads the app, presses `Ctrl+P` to jump to a note by content keyword (e.g., an error code inside a runbook), and later clicks **Clean Unused Assets** in Notes maintenance.
*   **Then:** Folder collapse state persists across reloads; IndexedDB-cached full-text search returns matching notes with snippets without re-reading unchanged files from disk; **Clean Unused Assets** scans all `notes/**/*.md`, displays a preview list of unreferenced `assets/` files and reclaimable MB, and deletes them only after explicit user confirmation while leaving all referenced images untouched.

### CUJ 5: Backward Compatibility, `Raw .md` Round-Trip & Write-Error Recovery

*   **Given:** Existing `v1.0.8` `notes/*.md` files with blank spacing lines, pipe tables, fenced code blocks, and flat `assets/img_...png` images.
*   **When:** The user opens a legacy note (without editing it), toggles `Rich` ↔ `Raw .md`, or loses folder write permission (`NotAllowedError`) while editing.
*   **Then:** Untouched legacy notes are not modified on open; `Raw .md` round-trips cleanly without losing blank lines, Cron/glob text, or image attributes; if a disk write fails, `_dirty` remains `true`, a persistent error banner offers `Retry`, `Re-authorize`, and `Download .md`, and closing the tab triggers a `beforeunload` warning.

## Technical Plan (Architecture)

### 1. Six-Module Decomposition (`file://`-Safe Classic Scripts)

The existing 2,653-line `js/notes.js` monolith is split into six ordered classic `<script defer src="js/...">` files loaded after `js/storage.js` and `js/syntax.js` in `index.html`. Each sub-module exposes a narrow `window.Notes*` namespace so pure logic (sanitization, Markdown codec, media helpers) can be executed directly inside Node's `vm` sandbox in `tests/smoke-test.js`.

```text
index.html (<script defer> load order)
  ├── js/storage.js        -> Cached notes tree, separate asset write queue, sharded assets/YYYY-MM/
  ├── js/syntax.js         -> Offline single-pass SyntaxHighlighter (unchanged)
  ├── js/notes-schema.js   -> window.NotesSchema: strict allowlist HTML sanitizer, theme color tokens, URL guard
  ├── js/notes-codec.js    -> window.NotesCodec: bidirectional .md <-> canonical DOM HTML + clipboard router
  ├── js/notes-media.js    -> window.NotesMedia: WebP worker compression, SHA-256 dedup, LRU IntersectionObserver,
  │                           drag-resize, floating image bar, Lightbox, manual Clean Unused Assets
  ├── js/notes-islands.js  -> window.NotesIslands: contenteditable="false" code block & zebra-table islands
  ├── js/notes-editor.js   -> window.NotesEditor: contenteditable surface, Range helpers, 50-step snapshot undo,
  │                           sticky OneNote ribbon, IME-safe '/' slash menu & Markdown shortcuts
  └── js/notes.js          -> Thin AppKernel module shell (~500 lines): lifecycle/cleanup, resizable sidebar,
                              persisted folder tree, IndexedDB full-text search & Ctrl+P, save/error banner
```

### 2. Canonical Document Format & Security Allowlist (`js/notes-schema.js` & `js/notes-codec.js`)

All notes remain standard `notes/**/*.md` files. Standard GitHub-Flavored Markdown is emitted by default for headings, paragraphs, blank spacer lines, lists, checklists, blockquotes, dividers, pipe tables, and dynamic 3+ backtick fenced code blocks. Allowlisted semantic inline HTML is emitted *only* when rich attributes that GFM cannot express are present:

*   **Theme-Safe Colors & Highlights:**
    *   Text color: `<span data-fg="red">text</span>` (`fg` allowlist: `red`, `amber`, `green`, `blue`, `purple`, `muted`).
    *   Highlight: `<mark data-bg="yellow">text</mark>` (`bg` allowlist: `yellow`, `green`, `blue`, `pink`, `amber`).
    *   Underline: `<u>text</u>`.
    *   CSS maps `[data-fg="..."]` and `[data-bg="..."]` to separate Light (Warm Paper) and Dark (Slate-Forest) token variables in `style.css` so colored notes stay legible in both themes. Raw `style="..."` attributes are always stripped.
*   **Sized & Aligned Images:**
    *   Default plain Markdown image (`![alt](assets/...)`) continues to parse cleanly.
    *   When width, alignment, or cached natural dimensions exist, serialize as:
        `<figure data-align="center"><img src="assets/2026-12/img_20261228_101530_a4f2.webp" alt="caption" width="520" data-w="1920" data-h="1080"></figure>`
    *   In the live DOM, the canonical POSIX path is always kept in `img.dataset.assetSrc`, while `img.src` holds the temporary `blob:` ObjectURL only when inside the viewport window.
*   **Sanitization & Pre-Write Security Invariants:**
    *   `NotesSchema.sanitizeHtml(rawHtml)` parses into an inert detached template/document (`DOMParser` / `<template>`), walks every node against a strict tag, attribute, and protocol allowlist (`https:`, `http:`, `mailto:`, `ssh:`), strips `<script>`, `<svg>`, `<iframe>`, `<object>`, `<style>`, all `on*` handlers, and all raw `style=` attributes. It runs on **both** clipboard paste and `.md` load, protecting `storage._vaultSecrets` in the JS heap.
    *   `NotesCodec.serializeDomToMarkdown(pageTitle, editorRoot)` reads image paths exclusively from `data-asset-src` (never `img.src`), normalizes `./assets/` or `../.../assets/` defensively, and runs a hard pre-write assertion that rejects any `blob:`, `data:image/`, `javascript:`, or OS absolute path (`file://`, `C:\`).
    *   Legacy `v1.0.8` compatibility: preserves 1:1 blank spacing lines (`<p class="note-spacer"><br></p>`), single-line boundary-aware Cron/glob/dunder inline emphasis rules (`*/15 * * * *`, `/var/log/*.log`, `env__prod_01`), and does not auto-save untouched legacy notes on open.

### 3. Constrained `contenteditable` Engine, Islands & CJK IME Safety (`js/notes-editor.js` & `js/notes-islands.js`)

```text
[Sticky OneNote Formatting Ribbon: Heading | B I U S `code` | Fg / Bg | Lists / Todo | Table | Code | Image | WebP/PNG]
----------------------------------------------------------------------------------------------------------------------
<div class="note-editor-root" contenteditable="true">
  <p>Editable flow text with <strong>bold</strong> and <mark data-bg="yellow">highlight</mark></p>
  <div class="note-island note-code-island" contenteditable="false">
      [Lang select] [Copy]  |  Unfocused: <pre><code class="syntax-code">  |  Focused: <textarea>
  </div>
  <p class="note-spacer"><br></p>   <-- Enforced guardian spacer between/around islands
  <div class="note-island note-table-island" contenteditable="false">
      <table class="notion-table"> (per-cell contenteditable="true" + in-place +Row/+Col/-Row/-Col) </table>
  </div>
  <p class="note-spacer"><br></p>
  <figure class="note-island note-image-island" contenteditable="false" data-align="center">
      <img data-asset-src="assets/2026-12/..." width="520" data-w="1920" data-h="1080" draggable="false">
      [Resize Corner Handle + Floating Bar on Single-Click; Lightbox on Double-Click]
  </figure>
  <p><br></p>
</div>
```

*   **No `document.execCommand`:** All ribbon and keyboard formatting (`Ctrl+B`, `Ctrl+I`, `Ctrl+U`, `Ctrl+E`, text color, highlight, heading/list conversion, link insertion) uses explicit DOM `Selection` / `Range` helpers on canonical tags (`<strong>`, `<em>`, `<u>`, `<code>`, `<span data-fg>`, `<mark data-bg>`). Ribbon `<select>` and color-picker popups save the active `Range` on `mousedown` and restore it before applying formatting.
*   **Unified Block Insertion:** The top ribbon, `/` slash palette, and Markdown typing shortcuts (`# `, `## `, `### `, `- `, `1. `, `[] `, `> `, `---`, ```` ``` ````) all invoke the same `NotesEditor.insertOrConvertBlock(...)` API so markup never diverges.
*   **CJK IME & Slash Guard:** Track composition via `compositionstart` / `compositionend` and require `!e.isComposing && !this._isComposing && e.keyCode !== 229` before evaluating `/` or Markdown space/enter triggers. If the text after `/` matches zero slash commands (e.g., `/etc/nginx`), close the popover immediately so `Enter` inserts a normal newline.
*   **Guardian Spacers & Boundary Bridges:** On load and after structural mutations, `ensureIslandGuardians()` guarantees a `<p><br></p>` before a leading island, after a trailing island, and between adjacent islands. Keydown handlers at island boundaries handle `ArrowUp` / `ArrowDown` / `Backspace` / `Delete` predictably (preventing accidental whole-island deletion on a single `Backspace` from the following line).
*   **50-Step Snapshot Undo/Redo:** Because custom Range helpers, island mutations, and native typing mix inside `contenteditable`, `NotesEditor` maintains a debounced (350 ms typing grouping, immediate on structural/ribbon/island commands) 50-entry snapshot stack storing `{ pageTitle, html, caretPath }` where `caretPath` encodes `[topLevelChildIndex, textOffset]`. `Ctrl+Z` and `Ctrl+Y` / `Ctrl+Shift+Z` restore snapshots without losing island bindings.
*   **Smart Clipboard Intent Router:**
    1.  If `text/html` contains a `<table>` (e.g., Excel/LibreOffice Calc) and is not a single-image paste, import as a clean table island rather than taking the fallback `image/png`.
    2.  Otherwise, if `clipboardData.items` contains one or more `image/*` blobs (e.g., Snipping Tool, browser copy-image, multi-image file copy), ingest **all** image items sequentially (removing the current `break;` after the first image).
    3.  Otherwise, if `text/html` is present (e.g., web page, OneNote, Word, Outlook), run `NotesSchema.sanitizeHtml(...)`; if any `<img>` references blocked `file://` or unreadable local paths, strip the broken tag and show a warning toast informing the user to paste images directly; if `<img>` has `data:image/*`, convert to a Blob and route through `NotesMedia.ingestImageBlob(...)` so Base64 never enters the note.
    4.  Otherwise, normalize plain text (`\r\n`, BOM, NBSP, tabs) via `NotesCodec` preserving blank lines and Cron/glob safety.

### 4. 205 MB Media Pipeline & Viewport Windowing (`js/notes-media.js` & `js/storage.js`)

```text
Image Paste / File Drop / File Picker
   │
   ├─► Immediate (<50 ms): Insert <figure class="note-image-island is-uploading"> placeholder
   │                       tagged with (targetFilename, editSessionId)
   │
   ├─► Background Compression (when WebP mode enabled, skipped if lossless PNG toggle ON):
   │     Blob-URL Worker (OffscreenCanvas.convertToBlob('image/webp', 0.85), max 2560px)
   │       └─► fallback if unsupported: main-thread <canvas>.toBlob('image/webp', 0.85) -> original PNG
   │     (image/svg+xml is blocked; rasterized or rejected to prevent stored XSS)
   │
   ├─► SHA-256 Content Dedup (crypto.subtle.digest):
   │     Check IndexedDB hash cache (workspace + sha256) -> verify handle exists -> reuse path if found
   │
   └─► Dedicated StorageService._assetWriteChain (isolated from data.json & .md writes):
         Write atomically to assets/YYYY-MM/img_YYYYMMDD_HHMMSS_<rand4>.<ext>
           ├─► If still on same (targetFilename, editSessionId): hydrate figure with data-asset-src & natural w/h
           └─► If user switched notes mid-upload: do NOT touch new note; patch targetFilename safely or notify user
```

*   **Viewport Windowing & Bounded RAM (< 250 MB):**
    *   Every `<img>` sets `decoding="async"` and reserves height via CSS `aspect-ratio: <data-w> / <data-h>` (when dimensions are stored) so unloaded placeholders match rendered height with zero scroll jump.
    *   An `IntersectionObserver` (`root: scrollEl`, `rootMargin: '500px 0px'`) queues visible/near-viewport images into a concurrency-4 loader (`storage.resolveAssetUrl(relPath)`).
    *   `NotesMedia` tracks active decoded images in an LRU map capped at **28 active ObjectURLs**; when exceeded, the least-recently-visible off-screen image has its `src` cleared and its ObjectURL revoked while keeping its sized placeholder intact.
    *   Backward compatibility: `storage.resolveAssetUrl()` continues resolving both flat `assets/img_...png` and sharded `assets/YYYY-MM/img_...webp` paths.
*   **Image Interactions:**
    *   **Single-click:** Selects the image island, reveals the bottom-right corner drag handle (`draggable="false"`, `setPointerCapture`, clamped between `120px` and `.notion-page` content width) and a compact floating bar (`25%`, `50%`, `75%`, `100%`, `Left`, `Center`, `Right`, `Caption`, `Copy Image`, `Zoom`, `Remove`).
    *   **Copy Image:** Reads the underlying asset file and writes a real `image/png` `ClipboardItem` via `navigator.clipboard.write(...)` so pasting into Slack/Teams/Outlook works (instead of copying a dead `blob:` URL).
    *   **Double-click / Zoom button:** Opens a full-screen Lightbox modal with `100%` / `Fit` toggle, caption display, download button, and `Esc` / backdrop close.
*   **Append-Only Safety & Manual Cleanup:**
    *   Removing an image from a note only removes the DOM `<figure>` (preserving `Ctrl+Z` and cross-note shared references).
    *   A **Clean Unused Assets** button in the Notes sidebar header opens a modal that: (1) flushes any active unsaved note, (2) scans all `notes/**/*.md` for `assets/...` references, (3) walks `assets/` recursively to find unreferenced files, (4) previews file count, total MB reclaimable, and filenames, and (5) deletes only after explicit confirmation.

### 5. Cached Note Tree, IndexedDB Full-Text Search & Failure Recovery (`js/storage.js` & `js/notes.js`)

*   **Cached Note Tree (Zero Rescan on Save):**
    *   `LocalStorageService` maintains `_notesTreeCache = { folders: [...], notesMap: Map<path, meta> }`.
    *   Initial scan on workspace connect walks `notes/` with bounded concurrency (`16` parallel `getFile()` calls).
    *   `writeNote`, `createNote`, `renameNote`, `moveNote`, `deleteNote`, `createFolder`, and `deleteFolder` update `_notesTreeCache` in memory in O(1) and emit `notes:updated` with delta metadata. `js/notes.js` patches the single active sidebar row in place (preserving sidebar scroll position, < 10 ms), and `js/dashboard.js` reads from the cached list instead of rescanning disk. A manual **Refresh** icon button in the Notes sidebar triggers a forced `listNotesTree({ force: true })` rescan for external edits.
*   **Sidebar Scaling & IndexedDB Full-Text Index (`opsdesk_notes_index`):**
    *   Sidebar width is user-resizable via a drag splitter (persisted in `localStorage` under `opsdesk_notes_sidebar_width`, clamped `200px`–`440px`).
    *   Folder collapse state persists per workspace in `localStorage`, with folder page-count badges, **Collapse All**, and **Reveal Active** buttons.
    *   An IndexedDB object store (`notes_fts`, keyed by `[workspaceName, path]`) caches `{ path, title, lastModified, size, bodyLower }`. On workspace connect, unchanged files (matching `size` + `lastModified`) are skipped; new/modified files are indexed in idle slices of 20 files so UI interaction never stalls. On `writeNote`, only the active file's index entry updates.
    *   Both the sidebar search box and a `Ctrl+P` Quick Open modal query filename/path matches immediately and append full-text content snippet matches from the IndexedDB index.
*   **Debounced Status, Auto-Save & Visible Failure Recovery:**
    *   Word/block count updates run on a 600 ms trailing debounce (never synchronously per keystroke).
    *   Auto-save debounce increases from 450 ms to **1,000 ms** (with immediate flush on `Ctrl+S`, note switch, blur/deactivate).
    *   `flushEditorSave()` wraps `storage.writeNote()` in `try/catch`: on failure (e.g., `NotAllowedError` after permission expiry or disk full), `_dirty` stays `true`, a persistent red toolbar banner appears with **Retry**, **Re-authorize**, and **Download .md** actions, and a `beforeunload` listener warns before closing the tab while `_dirty || _pendingUploads > 0`.

## Alternatives Considered

### Alternative A: Store Notes as `.html`-Only (`notes/*.html`)

*   **Pros:** Direct DOM-to-file round-trip without Markdown serialization; files can be opened directly in a web browser for viewing.
*   **Cons:** Breaks existing `js/storage.js` file handling (`sanitizeNoteFilename` appends `.md`; `listNotesTree` filters `.md`), breaks `js/dashboard.js` recent-notes integration, destroys `Raw .md` editing and external Markdown tool readability (VS Code, Obsidian, GitHub, `grep`), inflates text file size 2–4×, and prevents clean rollback to `v1.0.8` (all `.html` notes would disappear if downgraded).
*   **Reason for Rejection:** Rejected by unanimous review consensus across Migration, Tech Debt, Security, and Scale lenses in favor of keeping `notes/**/*.md` with a strict semantic HTML allowlist.

### Alternative B: Dual-Format Storage (`notes/*.md` + `notes/*.html`)

*   **Pros:** Allows legacy `.md` notes to remain untouched while new rich notes save as `.html`.
*   **Cons:** Introduces split-brain drift when external tools edit `.md` files, creates sidebar filename collisions because the sidebar strips file extensions, doubles rename/move/delete code paths in `js/storage.js`, and permanently doubles parser and maintenance surface.
*   **Reason for Rejection:** Rejected by Migration and Tech Debt review consensus; maintaining two parallel note formats adds permanent complexity without solving any problem that semantic HTML-in-Markdown cannot handle.

### Alternative C: Proprietary Structured JSON Format (`notes/*.json`)

*   **Pros:** Clean schema for image widths, alignment, callouts, and isolated blocks with no HTML sanitization complexity.
*   **Cons:** Unreadable outside Ops Desk (violates local-first portability) and still requires building a custom rich-text selection and editing engine in zero-dependency Vanilla JS.
*   **Reason for Rejection:** Rejected due to poor portability outside Ops Desk and high custom-editor maintenance cost.

### Alternative D: OneNote Infinite 2D Free-Form Canvas & Ink Drawing

*   **Pros:** Closest visual match to Microsoft OneNote's arbitrary `(x, y)` floating container placement and stylus drawing.
*   **Cons:** Overlapping absolute-positioned containers break or clip whenever the window or collapsible sidebar resizes; keyboard focus and cross-box selection are fragile in Vanilla JS; `(x, y)` coordinates cannot serialize cleanly to Markdown.
*   **Reason for Rejection:** Rejected by author (Edmund KO): a single-column rich-text flow covers daily SysAdmin runbook needs without the layout fragility and portability loss of a 2D canvas.

### Alternative E: Two-Phase Rollout (Keep Per-Block `<textarea>` Editor First)

*   **Pros:** Fixes the 4 primary performance bugs (directory rescan, double serialization, full DOM wipe, eager image decoding) and adds Lightbox zoom in ~250–350 lines with lower initial implementation surface.
*   **Cons:** Leaves core editing frustrations unresolved—no cross-paragraph text selection, no unified document-wide `Ctrl+Z`, no theme-safe OneNote highlights/text colors, and no direct WYSIWYG image drag-resizing—and requires throwing away interim block-editor patching work in a later rewrite.
*   **Reason for Rejection:** Rejected by author (Edmund KO): author chose to deliver the complete single-column OneNote rich-text WYSIWYG rewrite in one release, mitigating maintenance risk via strict 6-file modular decomposition, explicit Range helpers (no `execCommand`), and automated `tests/smoke-test.js` coverage.

### Alternative F: Keep Lossless PNG as Default Screenshot Format

*   **Pros:** Zero re-encoding step on paste and bit-for-bit original pixel fidelity for small terminal text.
*   **Cons:** Uncompressed HiDPI screenshots (2–5 MB each) keep a 205 MB library large on disk, slow File System Access writes and cloud-sync folders, and increase read/decode I/O.
*   **Reason for Rejection:** Rejected by author (Edmund KO): default background WebP compression (~0.85 quality, max 2560px) cuts library size by ~60–75%, while a lossless PNG toggle in the ribbon preserves exact fidelity whenever needed.

### Alternative G: Auto-Delete `assets/` Files When Removing an Image or Deleting a Note

*   **Pros:** Automatically reclaims disk space without manual maintenance.
*   **Cons:** Immediately breaks `Ctrl+Z` Undo after deleting an image block and risks destroying images referenced by another note (especially after SHA-256 deduplication or duplicating a note).
*   **Reason for Rejection:** Rejected by author (Edmund KO) and Security/Inventive reviewers: replaced with append-only writes during normal editing plus a manual **Clean Unused Assets** scanner with explicit preview confirmation.

### Alternative H: Defer IndexedDB Full-Text Search & Orphan Cleanup to a Later Version

*   **Pros:** Reduces initial release scope.
*   **Cons:** Filename-only filtering is insufficient for navigating 300–800 notes in a 205 MB library, and append-only image handling requires a built-in cleanup path from day one.
*   **Reason for Rejection:** Rejected by author (Edmund KO): both IndexedDB-cached full-text search (`Ctrl+P` + sidebar) and manual orphan asset cleanup are required in this release.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy (Vault Heap Isolation):**
    *   Because unlocked host passwords sit in `storage._vaultSecrets` inside the same JS runtime, `NotesSchema.sanitizeHtml()` runs on both clipboard paste and file load using a strict tag/attribute/protocol allowlist.
    *   `image/svg+xml` is blocked from asset ingestion in `js/storage.js` (`_mimeToExt` and `saveAsset`) to prevent stored SVG script execution.
    *   No `blob:`, `data:image/`, `javascript:`, or OS-specific absolute paths (`file://`, `C:\`) may ever pass `NotesCodec.serializeDomToMarkdown()`.
*   **Performance & Memory Budgets (205 MB / 600+ Pages):**
    *   Typing latency `< 8 ms`, page switch `< 120 ms`, paste-to-placeholder `< 50 ms`, sidebar patch `< 10 ms`, active decoded image RAM `< 250 MB` (enforced by 28-image LRU `IntersectionObserver` eviction and `decoding="async"`).
    *   `file://` zero-build constraint: WebP worker runs via an inline `Blob` URL (`URL.createObjectURL(new Blob([...]))`), never `new Worker('js/...')`, so direct local disk opening (`file:///.../index.html`) continues working without CORS errors.
*   **Rollout & Rollback Safety:**
    *   Zero-migration in-place upgrade: all existing `v1.0.8` `notes/*.md` files and flat `assets/img_...png` paths open without modification until edited.
    *   Rollback to `v1.0.8` opens every note and `assets/...` image without data loss; any allowlisted `<span data-fg>`, `<mark data-bg>`, or `<figure>` tags degrade to harmless inline HTML/text until re-opened in the new version.

### Additional Resources

*   Project constraints: `.agent/rules/project-rules.md`
*   Architecture & release history: `docs/CONVERSATION_CONTEXT.md`
*   Brainstorm synthesis: `concepts_brief.md` (7 parallel Goldfish reviews)

### Future Improvements

*   **Optional OneNote HTML Export Import Wizard:** A bulk folder importer that accepts exported `.html` + subfolder images from OneNote/Notion and rewrites local image references into sharded `assets/YYYY-MM/` Markdown notes.
*   **Split-Pane / Side-by-Side Note View:** Open two runbooks side by side when comparing production and UAT configurations.
*   **Image Lightbox Quick Annotations:** Basic offline rectangle/arrow callout overlay on screenshots before saving to `assets/`.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `index.html` (Modify)

*   **Type / Scope:** Application shell & script loader (`file://`-safe classic scripts).
*   **Rationale & Proposed Changes:**
    *   Load the 5 new Notes sub-modules via classic `<script defer src="js/...">` strictly in dependency order after `js/storage.js` and `js/syntax.js`, and immediately before `js/notes.js`:
        1. `js/notes-schema.js`
        2. `js/notes-codec.js`
        3. `js/notes-media.js`
        4. `js/notes-islands.js`
        5. `js/notes-editor.js`
        6. `js/notes.js`
    *   Bump `APP_VERSION` and `#app-version-pill` from `1.0.8` to `1.0.9`.

#### 2. `js/storage.js` (Modify)

*   **Type / Scope:** Local File System Access API persistence layer (`LocalStorageService`).
*   **Rationale & Proposed Changes:** Eliminate full-directory rescans during auto-save, isolate heavy screenshot writes from `data.json`/`.md` writes, fix multi-paste filename races, shard new assets by month, block SVG storage, and support LRU single-asset revocation and orphan cleanup.
    *   **Cached Note Tree (`_notesTreeCache`):**
        *   Add `_notesTreeCache = null` (cleared on disconnect/workspace switch).
        *   Update `listNotesTree({ force = false } = {})` to return the cached `{ folders, notes }` unless `force === true` or cache is empty; perform initial walk with bounded concurrency (`16` concurrent `handle.getFile()` calls).
        *   Patch `_notesTreeCache` in place inside `writeNote`, `createNote`, `renameNote`, `moveNote`, `deleteNote`, `createFolder`, and `deleteFolder`, emitting `notes:updated` with `{ action, path, oldPath, size, lastModified }`.
    *   **Isolated Asset Write Queue & Monthly Sharding:**
        *   Add `_assetWriteChain = Promise.resolve()` and `_enqueueAssetWrite(fn)` separate from `_writeChain` so multi-MB screenshot writes do not stall `data.json` or `.md` auto-saves.
        *   Remove `'image/svg+xml': 'svg'` from `_mimeToExt()` and reject `image/svg+xml` blobs in `saveAsset(blob, options)` to prevent stored SVG XSS.
        *   Move unique filename generation **inside** `_enqueueAssetWrite()` using monthly shards `assets/YYYY-MM/img_YYYYMMDD_HHMMSS_<rand4>.<ext>` (creating the `YYYY-MM` subdirectory on demand, eliminating sequential `getFileHandle` collision loops and flat-directory OS slowdown).
        *   Keep `resolveAssetUrl(relativePath)` backward-compatible with both legacy flat `assets/img_...png` and nested `assets/YYYY-MM/img_...webp` paths.
    *   **LRU Revocation & Orphan Asset APIs:**
        *   Add `revokeAssetUrl(relativePath)` to revoke and evict a single entry from `_assetUrlCache` (used by viewport LRU windowing without wiping visible images).
        *   Add `listAssetsRecursive()` returning `[{ path, size, lastModified }]` across `assets/` and `assets/YYYY-MM/`, `deleteAsset(relativePath)` (strictly scoped inside `assetsHandle`, rejecting `..`), and `assetExists(relativePath)` (used by SHA-256 dedup before reusing a cached path).
    *   **Settings & Version Sync:**
        *   Preserve `settings.notesImageFormat` (`'webp' | 'png'`, defaulting to `'webp'`) inside `_normalizeData()`.
        *   Update fallback `appVersion` to `'1.0.9'`.

#### 3. `js/notes-schema.js` (Create)

*   **Type / Scope:** Zero-dependency HTML sanitizer, theme token registry, and URL/path security guard (`window.NotesSchema`).
*   **Rationale & Proposed Changes:** Provide a single, headless-testable security boundary protecting `storage._vaultSecrets` from pasted or loaded XSS and preventing raw inline styles from breaking Light/Dark themes.
    *   Export `FG_TOKENS` (`['red', 'amber', 'green', 'blue', 'purple', 'muted']`) and `BG_TOKENS` (`['yellow', 'green', 'blue', 'pink', 'amber']`).
    *   Export `normalizeAssetPath(rawPath)`: normalizes `./assets/...` and `../.../assets/...` to strict POSIX `assets/...`; rejects `..`, `blob:`, `data:`, `file:`, `C:\`, and returns `null` if invalid.
    *   Export `isSafeLinkUrl(url)`: allows only `https:`, `http:`, `mailto:`, `ssh:`.
    *   Export `sanitizeHtml(rawHtml, { docFactory } = {})`: parses into an inert container, strips disallowed elements (`script`, `style`, `svg`, `iframe`, `object`, `embed`, `form`, `meta`, `link`), strips all `on*` and raw `style` attributes, keeps only canonical tags (`p`, `h1`–`h3`, `ul`, `ol`, `li`, `blockquote`, `hr`, `strong`, `em`, `u`, `del`, `code`, `pre`, `a`, `span`, `mark`, `figure`, `figcaption`, `img`, `table`, `thead`, `tbody`, `tr`, `th`, `td`, `br`, `input[type=checkbox]`) with allowlisted attributes (`data-fg`, `data-bg`, `data-align`, `data-asset-src`, `width`, `data-w`, `data-h`, `alt`, `href`, `checked`), and flags any stripped `file://` image references (`{ html, warnings, dataImageBlobs }`).
    *   Export `assertCleanMarkdownForDisk(mdText)`: throws an error if any serialized Markdown image/link contains `blob:`, `data:image/`, `javascript:`, or `file://`.

#### 4. `js/notes-codec.js` (Create)

*   **Type / Scope:** Bidirectional Markdown ↔ canonical DOM HTML codec and clipboard intent router (`window.NotesCodec`, plus backward-compatible `window.NotesMarkdown` alias).
*   **Rationale & Proposed Changes:** Decouple Markdown parsing/serialization from editor DOM state so legacy `v1.0.8` round-trip fidelity (blank lines, Cron/glob/dunder safety, dynamic 3+ backtick fences) and new semantic HTML tags are unit-tested independently in Node.
    *   Export `parseMarkdownToCanonicalHtml(mdText, escapeHtml)`: returns `{ pageTitle, html, blockCount }`. Preserves 1:1 blank spacing lines (`<p class="note-spacer"><br></p>`), Cron/glob/dunder-safe inline emphasis, checklists (`ul.note-checklist > li[data-checked]`), GFM pipe tables, dynamic 3+ backtick code blocks, legacy `![alt](assets/...)` images, and allowlisted `<span data-fg>`, `<mark data-bg>`, `<u>`, and `<figure data-align><img src="assets/..." width data-w data-h alt></figure>`.
    *   Export `serializeDomToMarkdown(pageTitle, rootEl)`: walks top-level children of the editor root in order, emitting standard GFM by default and allowlisted semantic HTML only when colors, underline, or image width/alignment/dimensions are set; reads image paths strictly from `data-asset-src`; invokes `NotesSchema.assertCleanMarkdownForDisk()` before returning.
    *   Export `normalizeClipboardText(rawText)` and `classifyClipboardIntent({ html, plainText, imageFiles })`: returns one of `'excel-table'`, `'images'`, `'rich-html'`, or `'plain-text'` (giving Excel `<table>` priority over fallback `image/png`, Snipping Tool `image/*` priority, and returning all image blobs for multi-paste).
    *   Maintain `window.NotesMarkdown` compatibility exports so existing `tests/smoke-test.js` Check 15 continues working alongside new Check 18.

#### 5. `js/notes-media.js` (Create)

*   **Type / Scope:** 205 MB media pipeline, viewport LRU windowing, image resize/floating bar, Lightbox, and orphan cleanup (`window.NotesMedia`).
*   **Rationale & Proposed Changes:** Keep active decoded image RAM under 250 MB, prevent paste freezes and multi-paste races, and deliver OneNote-grade image interaction.
    *   **Compression & Dedup:**
        *   `compressImageBlob(blob, { format: 'webp' | 'png', quality: 0.85, maxEdge: 2560 })`: spawns a lazily-initialized inline Blob-URL Worker using `createImageBitmap` + `OffscreenCanvas.convertToBlob` (`file://`-safe), with progressive fallback to main-thread `<canvas>.toBlob` and original PNG. Returns `{ blob, width, height }`.
        *   `computeSha256Hex(blob)` via `crypto.subtle.digest('SHA-256', ...)` + IndexedDB store (`opsdesk_asset_hashes`, keyed by `[workspaceName, sha256]`) to reuse identical assets after verifying `storage.assetExists(path)`.
    *   **Session-Scoped Ingest:**
        *   `ingestImageBlobs(blobs, { targetFilename, sessionId, insertPlaceholder, onHydrate, onError, storage, format })`: inserts immediate `<figure class="note-image-island is-uploading">` placeholders (< 50 ms), processes blobs sequentially through compress → dedup → `storage.saveAsset()`, and verifies `(targetFilename, sessionId)` before mutating live DOM (if the user switched notes mid-upload, leaves the newly open note untouched and patches or notifies safely).
    *   **Viewport Windowing (`createViewportLoader`):**
        *   `IntersectionObserver` (`root: scrollEl`, `rootMargin: '500px 0px'`) with max 4 concurrent `storage.resolveAssetUrl()` calls and a 28-entry LRU `Map` that evicts least-recently-visible off-screen images (`img.removeAttribute('src')` + `storage.revokeAssetUrl(relPath)`) while CSS `aspect-ratio: data-w / data-h` preserves vertical height.
    *   **Image Selection, Resize, Copy & Lightbox:**
        *   Single-click selects `<figure class="note-image-island">`, shows corner drag-resize handle (`draggable="false"`, `setPointerCapture`, clamped `120px`..container width) and compact floating bar (`25% / 50% / 75% / 100%`, `Left / Center / Right`, `Caption`, `Copy Image` via `ClipboardItem` PNG blob, `Zoom`, `Remove`).
        *   Double-click (or `Zoom` button) opens the full-screen Lightbox overlay (`Fit / 100%`, caption, download, `Esc`/backdrop close).
    *   **Manual Maintenance (`openCleanUnusedAssetsModal(ctx)`):**
        *   Flushes active note, scans all `notes/**/*.md` for `assets/...` regex references, diffs against `storage.listAssetsRecursive()`, previews orphan count, reclaimable MB, and filenames, and deletes only after user confirmation.

#### 6. `js/notes-islands.js` (Create)

*   **Type / Scope:** Isolated non-`contenteditable` widgets (`window.NotesIslands`).
*   **Rationale & Proposed Changes:** Prevent browser `contenteditable` from corrupting SysAdmin code snippets or mangling tables on `Backspace`.
    *   `createCodeIsland({ lang, code }, callbacks)`: renders `<div class="note-island note-code-island" contenteditable="false">` with language `<select>`, verbatim `Copy` button, unfocused syntax-highlighted `<pre><code class="syntax-code">` (using `window.SyntaxHighlighter`), and focus-to-edit `<textarea>` with `Tab` indentation and `Ctrl+Enter` exit-to-paragraph.
    *   `createTableIsland({ rows }, callbacks)`: renders `<div class="note-island note-table-island" contenteditable="false">` with zebra-striped `<table class="notion-table">`, per-cell `contenteditable="true"` `<th>`/`<td>` (plain text + inline formatting, `Tab`/`Shift+Tab` cell traversal), and in-place `+ Row`, `+ Col`, `- Row`, `- Col` controls that mutate only the table DOM without rebuilding the page.
    *   `ensureIslandGuardians(editorRoot)`: enforces `<p class="note-spacer"><br></p>` before leading islands, after trailing islands, and between adjacent islands so the caret can never be trapped.

#### 7. `js/notes-editor.js` (Create)

*   **Type / Scope:** Constrained OneNote-style `contenteditable` editor surface (`window.NotesEditor`).
*   **Rationale & Proposed Changes:** Provide fast native typing, cross-paragraph selection, OneNote ribbon formatting, 50-step snapshot Undo/Redo, and CJK-safe `/` and Markdown shortcuts without `document.execCommand`.
    *   **Sticky Formatting Ribbon:** Controls for Block Type (`Normal`, `H1`, `H2`, `H3`, `Quote`), `B`, `I`, `U`, `S`, `` `Code` ``, Text Color dropdown (`data-fg`), Highlight dropdown (`data-bg`), Bullet / Numbered / Checklist, Table, Code Block, Divider, Insert Image (file picker), and `WebP / PNG` paste-format toggle. Saves active `Range` on `mousedown` and restores before applying edits.
    *   **Explicit DOM Range Helpers:** `toggleInlineTag(tagName, attrObj)`, `setBlockType(targetType)`, `insertOrConvertBlock(type, payload)` shared across ribbon, `/` palette, and Markdown shortcuts.
    *   **50-Step Snapshot Undo/Redo:** Debounced 350 ms typing snapshot + immediate snapshots before structural/ribbon/paste/island actions; stores `{ pageTitle, html, caretPath: [childIdx, textOffset] }` and intercepts `Ctrl+Z`, `Ctrl+Y`, and `Ctrl+Shift+Z`.
    *   **CJK IME & Slash Guard:** Tracks `compositionstart`/`compositionend` (`_isComposing`) and checks `!e.isComposing && e.keyCode !== 229` on all `/` and Markdown live shortcuts (`# `, `## `, `### `, `- `, `1. `, `[] `, `> `, `---`, ```` ``` ````). Dismisses slash popover immediately when query matches zero items (e.g., `/etc/nginx`).
    *   **Unified Paste & Drop Handlers:** Delegates to `NotesCodec.classifyClipboardIntent()` and `NotesMedia.ingestImageBlobs()`, plus drag-and-drop image file handling directly onto the editor canvas.

#### 8. `js/notes.js` (Modify)

*   **Type / Scope:** Thin `AppKernel` Notes module shell (~500 lines).
*   **Rationale & Proposed Changes:** Orchestrate lifecycle (`mount`, `onActivate`, `onDeactivate`, `ctx.onCleanup`), large-notebook sidebar, IndexedDB full-text search, `Ctrl+P` Quick Open, debounced saves, and failure recovery.
    *   **Resizable Persisted Sidebar:** Drag splitter persisting width (`200px`–`440px`) in `localStorage`; persisted `_collapsedFolders` per workspace; folder page counts; **Collapse All**, **Reveal Active**, **Refresh**, and **Clean Unused Assets** controls.
    *   **Incremental Sidebar Patch (< 10 ms):** On `flushEditorSave()`, patch only the active note row's size/timestamp in place without rebuilding the tree or losing scroll position.
    *   **IndexedDB Full-Text Search & `Ctrl+P` Quick Open:** Manage `opsdesk_notes_fts` object store keyed by `[workspaceName, path]`; warm index in idle slices of 20 files after mount (skipping unchanged `size + lastModified` entries); update active note entry on save; surface instant filename + content snippet results in both sidebar search and `Ctrl+P` modal.
    *   **Debounced Status, Auto-Save & Recovery:** 600 ms debounced word/block counter; 1,000 ms auto-save debounce (immediate flush on `Ctrl+S`, note switch, deactivate); persistent red error banner (`Retry`, `Re-authorize`, `Download .md`) preserving `_dirty = true` on `writeNote()` failure; `beforeunload` warning while `_dirty || _pendingUploads > 0`; `Rich` ↔ `Raw .md` mode toggle.

#### 9. `js/dashboard.js` (Modify)

*   **Type / Scope:** Dashboard overview module.
*   **Rationale & Proposed Changes:** Consume the cached `storage.listNotes()` so `notes:updated` events emitted during Notes auto-save no longer trigger redundant full-directory disk scans.

#### 10. `style.css` (Modify)

*   **Type / Scope:** Light (Warm Paper & Forest Teal) and Dark (Slate-Forest) stylesheets.
*   **Rationale & Proposed Changes:**
    *   Define Light and Dark CSS variables for `--note-fg-*` (6 semantic text colors) and `--note-bg-*` (5 semantic highlight colors) checked for readability on both `--bg-sheet` and `--table-stripe-bg`.
    *   Add styles for sticky `.notes-ribbon`, `.note-editor-root`, `.note-island`, `.note-image-island` (frameless default, selection outline, corner resize handle, floating action bar, `.is-uploading` state), `.note-lightbox-overlay`, `.notes-sidebar-resizer`, `.notes-error-banner`, and `.notes-quick-open-modal`.

#### 11. `tests/smoke-test.js` (Modify)

*   **Type / Scope:** Zero-dependency Node regression test suite.
*   **Rationale & Proposed Changes:**
    *   Bump sandbox `kernel.version` to `'1.0.9'` and load `js/notes-schema.js`, `js/notes-codec.js`, `js/notes-media.js`, `js/notes-islands.js`, `js/notes-editor.js`, and `js/notes.js` in order.
    *   Keep existing Checks 1–16 green (updating Check 14 DOM/CSS assertions for the new script tags and Light/Dark note tokens).
    *   Add Checks 17–21:
        *   **Check 17:** `NotesSchema` XSS sanitization (strips `<script>`, `<img onerror>`, `<svg onload>`, `javascript:`, Outlook `style=`, and blocks `image/svg+xml`).
        *   **Check 18:** `NotesCodec` canonical `.md` round-trip (semantic colors, highlights, underline, sized/aligned `<figure>`, `v1.0.8` blank spacers, Cron/globs/dunders, and pre-write rejection of `blob:`/`data:image/`/`file://`).
        *   **Check 19:** Clipboard intent router (Excel `<table>` + `image/png` chooses table; Snipping Tool multi-image returns all blobs; OneNote `file://` produces warning; Notepad preserves blank lines).
        *   **Check 20:** `StorageService` cached note tree O(1) incremental patch (no rescan on `writeNote`), parallel `saveAsset()` monthly `assets/YYYY-MM/` uniqueness, `image/svg+xml` rejection, and recursive orphan asset scan/delete.
        *   **Check 21:** Session-scoped async upload isolation (switching notes mid-upload never mutates the new note) and failed `writeNote()` preserving `_dirty === true`.

#### 12. `README.md` & `docs/CONVERSATION_CONTEXT.md` (Modify)

*   **Type / Scope:** Project documentation and agent context ledger.
*   **Rationale & Proposed Changes:** Update file & architecture map with the 5 new `js/notes-*.js` scripts, bump version to `v1.0.9`, record settled OneNote WYSIWYG + 205 MB media/search architecture decisions, update smoke test count (`21`), and append `v1.0.9` release history.

### Verification Plan

*   **Automated Regression Suite (Mandatory):** Run `node tests/smoke-test.js` — all 21 checks must pass (`exit code 0`), including syntax validation of all JS files and inline `index.html` scripts, zero external CDN/URL check in `style.css`, and all security/codec/storage invariants.
*   **Headless Chromium E2E & Visual Verification (Playwright):**
    *   Verify all 5 CUJs end-to-end across both Light and Dark themes with `0` console errors and `0` page errors:
        1. CJK IME composition simulation (`compositionstart`/`compositionend`) + `/` slash menu + `/etc/nginx` dismissal + cross-paragraph selection + `Ctrl+Z`/`Ctrl+Y` snapshot undo + ribbon highlight/color theme contrast.
        2. Multi-image paste/drop -> `< 50 ms` placeholder -> WebP `assets/YYYY-MM/` save -> single-click corner drag-resize & alignment -> double-click Lightbox -> 40-image scroll verifying LRU cap (`<= 28` active ObjectURLs) and zero scroll jump.
        3. Excel HTML table paste, Outlook XSS payload stripping, OneNote `file://` warning, and Notepad Cron/glob paste.
        4. 600-note tree benchmark confirming `writeNote()` patches sidebar in `< 10 ms` without rescanning `notes/`, persisted folder collapse across reload, `Ctrl+P` full-text search via IndexedDB, and **Clean Unused Assets** preview + confirmed deletion.
        5. Untouched `v1.0.8` `.md` open, `Rich` ↔ `Raw .md` round-trip, and simulated `NotAllowedError` triggering the persistent error recovery banner (`Retry` / `Re-authorize` / `Download .md`).
*   **Direct `file://` Compatibility Check:** Confirm `index.html` opens cleanly via `file://` with zero ES-module or Worker CORS errors (Blob-URL WebP worker verified under `file://`).

--------------------------------------------------------------------------------

*Drafted with EGM*
