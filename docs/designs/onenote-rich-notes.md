# OneNote-Style Rich Notes & 205 MB Media Architecture

*   **Author:** Edmund KO
*   **Status:** Approved
*   **Date:** 2026-12-28

--------------------------------------------------------------------------------

## Overview

SysAdmin Ops Desk is a 100% offline, zero-dependency, local-first workspace running directly in Chromium-based browsers via the File System Access API. Its current Notes module (`js/notes.js`, 2,653 lines) implements a per-block `<textarea>` Markdown editor that becomes sluggish on long documents, stalls during auto-save as page counts grow, spikes browser RAM when pages hold many screenshots, and limits pasted images to fixed 480px-tall cards with no resizing or zoom.

This design replaces the current block-textarea Notes editor with a fast, single-column OneNote-style rich-text WYSIWYG editor built on a single canonical `notes/**/*.md` file format (standard GitHub-Flavored Markdown plus a strict semantic inline-HTML allowlist). It preserves the `/` slash command palette, Markdown typing shortcuts, and isolated syntax-highlighted code blocks while re-architecting file I/O, image compression/windowing, clipboard sanitization, and sidebar indexing to support a ~205 MB, multi-hundred-page heavy-screenshot notebook.

## The Problem

A SysAdmin migrating or operating a OneNote-scale knowledge base (~205 MB total size, 300–800 pages across nested folders, 500–2,000 screenshots, and 20–50 screenshots on long incident runbooks) hits four compounding failures in the `v1.0.8` Notes module:

1.  **Editing and Auto-Save Lag:**
    *   Every keystroke serializes the entire document to Markdown twice just to count words, while forcing synchronous layout reflows to resize textareas.
    *   Every structural edit (`Enter`, `Backspace` merge, block conversion, paste, table edit, image insert) wipes and recreates the entire block DOM list, causing scroll jumps, image flicker, and repeated syntax-highlighting work.
    *   Every 450 ms typing pause triggers a full recursive directory scan of `notes/` (calling `getFile()` serially on every `.md` file: 0.3–1.8 s on local SSDs and 3–12 s on synced folders at 600 pages) and rebuilds the sidebar DOM, resetting scroll position.
2.  **Unusable Screenshot Workflows and Memory Exhaustion:**
    *   Every image on an open page is resolved eagerly at once. Forty 2560×1440–4K screenshots decode into 600 MB–1.3 GB of RGBA bitmaps in memory, causing scroll jank or tab crashes.
    *   Pasted screenshots are trapped in bordered 480px-max-height cards with permanent `assets/...` footer clutter, no drag-to-resize, no alignment, no full-screen zoom (Lightbox), no drag-and-drop file import, and no multi-image paste.
    *   Saving large uncompressed PNGs shares a single write queue with `data.json` and note saves, probes flat `assets/` filenames sequentially outside the write lock (causing multi-paste collisions), and offers no compression or orphan-asset maintenance.
3.  **Per-Block Editing Friction vs. OneNote Expectations:**
    *   Because each paragraph lives in a separate `<textarea>`, users cannot drag-select text across paragraphs, delete/copy multi-block ranges, use document-wide `Ctrl+Z` / `Ctrl+Y` undo, or apply OneNote-style text colors and highlights that stay readable across Light and Dark themes.
    *   No IME composition guard protects Traditional Chinese / Cantonese IMEs (Cangjie, Quick, Bopomofo, Jyutping) from triggering `/` or Markdown shortcuts mid-composition.
4.  **Large-Notebook Navigation and Data-Safety Gaps:**
    *   The fixed 248px sidebar clips nested folder names, resets all folders to expanded on reload, and searches filenames only—making 300–800 pages hard to find.
    *   Switching notes while an image is saving injects the image into the wrong note, failed saves do not offer in-place recovery without losing unsaved edits, and introducing rich HTML paste creates an XSS-to-Vault exfiltration risk unless strictly sanitized.

**Proposed Solution:** Deliver a single-release modular rewrite of the Notes editor and workspace media/indexing layer: a constrained `contenteditable` single-column editor with a sticky OneNote-style formatting ribbon, `/` slash menu, IME-safe Markdown shortcuts, isolated code-block, table, and image islands, viewport-windowed lazy image loading with default WebP compression and monthly `assets/YYYY-MM/` sharding, an in-memory cached note tree with full-text search, and strict paste/load HTML sanitization over the existing `notes/**/*.md` format.

## Goals

*   **Performance at 205 MB / 600+ Page Scale:**
    *   Keystroke processing latency **< 8 ms** on long notes.
    *   Page switch to interactive **< 120 ms**.
    *   Screenshot paste/drop to visible placeholder **< 50 ms** (non-blocking background write/compression).
    *   Active decoded image RAM per open page bounded to **< 250 MB** via viewport windowing (28-image LRU cap).
    *   Sidebar update on auto-save **< 10 ms** (in-memory single-entry metadata patch, zero full-directory rescan).
*   **OneNote-Style Rich Editing + Markdown Ergonomics:**
    *   Single-column WYSIWYG flow with free cross-paragraph selection, 50-step canonical snapshot Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), and a compact sticky top formatting ribbon (headings, bold, italic, underline, strikethrough, inline code, link, theme-safe text & highlight colors, lists, checklists, `Quote / Callout`, tables, code block, divider, insert image, and `WebP / PNG` format toggle).
    *   Preserve `/` slash command palette (`↑`/`↓`/`Enter`/`Esc`, auto-dismissing on non-matching paths like `/etc/nginx`) and live Markdown typing shortcuts (`# `, `## `, `### `, `- `, `1. `, `[] `, `> `, `---`, ```` ``` ````), strictly gated against CJK IME composition.
    *   Keep SysAdmin code blocks and tables isolated from rich-text flow, with syntax highlighting (`js/syntax.js`) and verbatim code copying.
*   **First-Class Screenshot & Media Pipeline:**
    *   Clean frameless image rendering; single-click selects image (corner drag-resize handle clamped to page width + compact floating toolbar for preset sizes, alignment, caption, copy image, zoom, remove); double-click opens full-screen Lightbox zoom.
    *   Support multi-image `Ctrl+V` paste, drag-and-drop image files, and `/` or toolbar file picker; resolve clipboard format conflicts (spreadsheet HTML tables vs. screenshot images).
    *   Default WebP compression (0.85 quality, max 2560px) with a lossless PNG toggle, SHA-256 paste deduplication, viewport lazy loading (28-image ref-counted LRU cap), and monthly `assets/YYYY-MM/` sharding (backward-compatible with existing flat `assets/`).
    *   Keep `assets/` strictly append-only during editing and provide a manual, fail-closed **"Clean Unused Assets"** scan-and-confirm maintenance tool.
*   **100% Portable `.md` Compatibility & Security Invariants:**
    *   Maintain `notes/**/*.md` as the sole canonical on-disk format with zero breaking changes to existing `v1.0.8` Markdown notes (preserving blank spacing lines, Cron/glob inline safety, tables, fenced code, and `Rich (formerly Blocks) ↔ Raw .md` mode).
    *   Block XSS on both paste and load (protecting unlocked Password Vault secrets in memory), reject remote `http(s)` image fetches in untrusted HTML, and strictly reject `image/svg+xml` ingestion everywhere.
    *   Guarantee `blob:`, `data:image/`, and OS-specific paths (`C:\`, `file://`) are never persisted to disk.
    *   Prevent silent data loss via session-scoped async image uploads, in-place write-permission re-authorization (without remounting/wiping unsaved edits), a persistent save-error recovery banner (`Retry` / `Re-authorize` / `Download .md`), and a `beforeunload` dirty/upload guard.
*   **Large-Notebook Navigation & Maintainability:**
    *   Add a resizable sidebar, persisted folder collapse state, folder counts, Collapse-All / Reveal-Active-Page / Refresh actions, `Ctrl+P` quick-open, and full-text search across `notes/**/*.md` (in-memory primary index with best-effort IndexedDB persistence keyed by a persistent workspace UUID).
    *   Decompose the Notes subsystem into focused, `file://`-safe classic `<script defer>` modules with clean unidirectional dependencies and automated regression coverage.

## Non-Goals

*   **Infinite 2D Free-Form Canvas & Ink Drawing:** Arbitrary `(x, y)` overlapping floating text boxes and stylus/freehand drawing are explicitly excluded (rejected by author).
*   **Alternative or Dual On-Disk Note Formats:** Storing notes as `.html`-only, dual `.md`+`.html`, or proprietary `.json` is explicitly excluded.
*   **Automatic Deletion of `assets/` Files on Edit/Delete:** Removing an image from a note or deleting a note will never automatically delete files from `assets/` (protects Undo and cross-note shared images).
*   **Direct Binary `.one` File Parsing:** Importing proprietary Microsoft OneNote `.one` / `.onepkg` binary files is out of scope; migration happens via clipboard paste or Markdown import.
*   **External Dependencies or Build Tooling:** Adding npm packages, third-party WYSIWYG frameworks (ProseMirror, TipTap, Quill, Slate), bundlers, or external CDN links violates project rules and is excluded.

## Open Questions

None.

## Critical User Journeys (CUJs)

### CUJ 1: Fast Runbook Authoring with OneNote Formatting, Slash Menu & CJK IME

*   **Given:** A mounted workspace containing 500+ `.md` notes across nested folders and an open runbook note in Light or Dark mode.
*   **When:** The user types continuously in Traditional Chinese (Cangjie/Quick/Pinyin IME) and English, types `/code` to insert a Bash block, types `# ` and `- ` shortcuts, applies a warning highlight and text color from the top formatting ribbon, selects across two paragraphs to copy/delete, and presses `Ctrl+Z` to undo.
*   **Then:** Typing stays under 8 ms per keystroke with zero DOM flashes or sidebar scroll resets; IME `Space`/`Enter`/`↑`/`↓` never falsely trigger `/` or Markdown shortcuts; typing `/etc/nginx/nginx.conf` dismisses the slash palette cleanly; code block stays syntax-highlighted and verbatim-copyable; highlights remain readable after toggling Light ↔ Dark mode; `Ctrl+Z` restores the cross-paragraph edit (and keeps code/table islands interactive); auto-save updates only the active note entry in the sidebar without rescanning `notes/`.

### CUJ 2: Heavy Screenshot Paste, Resize, Lightbox & Memory-Bounded Reading

*   **Given:** A long troubleshooting runbook that will hold 30+ high-resolution screenshots (~205 MB workspace total).
*   **When:** The user pastes 3 screenshots via `Ctrl+V` or drags image files onto the page (with default WebP compression enabled), clicks an image to drag-resize it to 520px and center-align it, copies an image back to the clipboard, double-clicks to zoom full-screen in the Lightbox, switches to another note while a paste is still saving, and scrolls rapidly down a 40-image note (including two deduplicated references to the same screenshot).
*   **Then:** Placeholders appear in under 50 ms; all 3 images save uniquely into `assets/YYYY-MM/` as WebP (or deduplicate if identical SHA-256) without blocking note saves; switching notes mid-upload finishes writing the asset to disk, leaves the newly opened note untouched, and notifies the user with the saved `assets/...` path; `Copy Image` transcodes WebP to PNG for clipboard paste (falling back to PNG download if clipboard write is blocked under `file://`); the `.md` file on disk stores only `assets/...` paths with width/alignment metadata (never `blob:` or `data:`); scrolling loads nearby images via viewport observation and evicts distant bitmaps past the 28-image ref-counted LRU cap without revoking a shared URL still visible on screen, keeping decoded RAM under 250 MB with zero vertical scroll jump.

### CUJ 3: Safe External Paste (Excel, Notepad, Web/Outlook, OneNote)

*   **Given:** An open note and an unlocked Password Vault holding encrypted host credentials in memory.
*   **When:** The user pastes (a) an Excel range containing both an HTML data `<table>` and fallback `image/png`, (b) multi-line Notepad text with Cron expressions (`*/15 * * * *`) and file globs (`/var/log/*.log`), (c) a web/Outlook snippet containing `<script>`, `<img onerror=...>`, `<svg>`, remote tracking `<img>`, `javascript:` links, layout wrapper tables, and fixed white/black inline CSS, and (d) OneNote content referencing blocked `file:///C:/...` images.
*   **Then:** Excel pastes as an editable table island (not a screenshot), while Outlook layout tables are flattened cleanly; Notepad text preserves blank lines without corrupting Cron/globs; all XSS payloads, remote images, and raw `style=` attributes are stripped on paste and load so Vault secrets remain isolated and Dark Mode stays legible; OneNote `file://` image references trigger a clear user warning instead of saving broken paths.

### CUJ 4: 205 MB Library Navigation, Full-Text Search & Orphan Asset Cleanup

*   **Given:** A workspace with 600 notes in nested folders and accumulated unused screenshots in `assets/` after months of edits.
*   **When:** The user collapses folders and reloads the app, presses `Ctrl+P` (while in Notes) to jump to a note by content keyword (e.g., an error code inside a runbook), renames or deletes a note, and later clicks **Clean Unused Assets** in Notes maintenance.
*   **Then:** Folder collapse state persists across reloads; full-text search immediately matches filenames and returns content snippet matches from the workspace-UUID-keyed index without re-reading unchanged files from disk (pruning renamed/deleted entries automatically); **Clean Unused Assets** drains active write queues, scans all `notes/**/*.md` (failing closed if any note cannot be read), displays a preview list of unreferenced `assets/` files and reclaimable MB, and deletes them only after explicit confirmation while leaving all referenced images untouched.

### CUJ 5: Backward Compatibility, `Rich ↔ Raw .md` Round-Trip & Write-Error Recovery

*   **Given:** Existing `v1.0.8` `notes/*.md` files with blank spacing lines, pipe tables, fenced code blocks, and flat `assets/img_...png` images (without stored natural dimensions).
*   **When:** The user opens a legacy note (without editing it), scrolls through its legacy images, toggles `Rich (formerly Blocks) ↔ Raw .md`, or loses folder write permission (`NotAllowedError`) while editing.
*   **Then:** Untouched legacy notes are not modified on open (natural dimensions backfill in memory on `onload` without marking the note dirty); `Rich ↔ Raw .md` round-trips cleanly without injecting synthetic guardian blank lines, re-sanitizes raw edits on `Raw → Rich`, and preserves Cron/glob text and image attributes; if a disk write fails, unsaved state stays dirty, a persistent error banner offers **Retry**, in-place **Re-authorize** (requesting write permission without remounting or wiping unsaved edits), and **Download .md**, and closing the tab triggers a `beforeunload` warning.

## Technical Plan (Architecture)

### 1. Unidirectional Six-Module Architecture (`file://`-Safe Classic Scripts)

The Notes subsystem is decomposed into six ordered classic `<script defer>` modules forming a strict unidirectional dependency DAG (no upward or circular dependencies):

```text
Storage & Shared Utilities
  ├── js/storage.js        -> Cached notes tree, ref-counted ObjectURLs, isolated asset write queue,
  │                           sharded assets/YYYY-MM/, in-place write re-authorization, asset primitives
  └── js/syntax.js         -> Offline single-pass SyntaxHighlighter (unchanged)

Notes Subsystem (strict downward dependency order)
  ├── js/notes-schema.js   -> Pure: per-tag HTML allowlist sanitizer, theme color tokens, path/URL/SVG guards
  ├── js/notes-codec.js    -> Pure: bidirectional .md <-> canonical HTML codec + clipboard intent classifier
  ├── js/notes-islands.js  -> Isolated code-block & zebra-table islands, guardian spacers, island hydration
  ├── js/notes-media.js    -> WebP/PNG compression, SHA-256 dedup, session-scoped ingest, viewport LRU loader,
  │                           image selection/drag-resize/floating bar, WebP->PNG copy, Lightbox
  ├── js/notes-editor.js   -> Constrained contenteditable surface, Range helpers, 50-step canonical Undo/Redo,
  │                           sticky OneNote ribbon, IME-safe '/' & Markdown shortcuts, paste/drop dispatch
  └── js/notes.js          -> Thin AppKernel shell: lifecycle/cleanup matrix, resizable persisted sidebar,
                              in-memory + IndexedDB FTS & Ctrl+P, Clean Unused Assets orchestration, save recovery
```

### 2. Canonical Document Format, 3-Step Parse/Sanitize Pipeline & Security Allowlist

All notes remain standard `notes/**/*.md` files. Standard GitHub-Flavored Markdown is emitted by default for headings, paragraphs, intentional blank spacing lines, lists, checklists (`- [ ]` / `- [x]`), `Quote / Callout` (`>` blockquotes), dividers, pipe tables, and dynamic 3+ backtick fenced code blocks. Allowlisted semantic inline HTML is emitted *only* when rich attributes that GFM cannot express are present:

*   **Theme-Safe Colors & Highlights:**
    *   Text color: `<span data-fg="red">text</span>` (`fg` tokens: `red`, `amber`, `green`, `blue`, `purple`, `muted`).
    *   Highlight: `<mark data-bg="yellow">text</mark>` (`bg` tokens: `yellow`, `green`, `blue`, `pink`, `amber`).
    *   Underline: `<u>text</u>`.
    *   Light (Warm Paper) and Dark (Slate-Forest) themes define paired CSS variables for every color token so styled text remains legible on both sheet backgrounds and striped table rows. Raw `style="..."` attributes are always stripped.
*   **Checklists, Quotes & Images:**
    *   **Checklists:** Rendered as `<ul class="note-checklist"><li data-checked="true|false">` with a clickable non-editable checkbox marker span (avoiding `<input type="checkbox">` caret traps and `innerHTML` state loss), serializing cleanly as `- [ ]` / `- [x]`.
    *   **Quote / Callout:** Unified across the ribbon, `/` menu, and `> ` shortcut as Markdown blockquotes (`>`).
    *   **Sized & Aligned Images:** Legacy plain Markdown images (`![alt](assets/...)`) parse cleanly. When width, alignment, or cached natural dimensions exist, serialize as:
        `<figure data-align="center"><img src="assets/2026-12/img_20261228_101530_a4f2.webp" alt="caption" width="520" data-w="1920" data-h="1080"></figure>`
        Captions are stored strictly in `img[alt]` on disk; the live image island renders a UI `<figcaption>` derived from `alt`.
*   **3-Step Load & Sanitize Pipeline (No Sanitizer-vs-Parse Contradiction):**
    1.  **Block & Fenced-Code Parse First:** Parse Markdown block structure and dynamic 3+ backtick fenced code blocks first so literal `<script>` or HTML examples inside code blocks are never altered.
    2.  **Per-Tag Sanitization of Untrusted Inline / Pasted HTML:** Run the sanitizer on untrusted inline HTML fragments (during `.md` load and `Raw → Rich` switches) and on pasted external HTML using a strict **per-tag** attribute allowlist. Strip disallowed elements (`script`, `style`, `svg`, `iframe`, `object`, `embed`, `form`, `meta`, `link`), strip control characters before URL protocol checks (`https:`, `http:`, `mailto:`, `ssh:`), ban `id`, `name`, `class`, `style`, and `contenteditable` from untrusted input (preventing DOM clobbering and editor hijack), reject remote `http(s)` `img[src]` (preventing offline tracking fetches), and normalize valid `assets/...` `img[src]` values into `data-asset-src` with **no** `src` attribute in live DOM (preventing 404 console errors prior to ObjectURL hydration).
    3.  **Canonical Wrapping & Island Hydration:** Wrap canonical blocks (`note-spacer` for intentional blank lines, `note-guardian` for synthetic island spacers, `note-checklist` for checklists) and hydrate code, table, and image islands in one pass.
*   **Path Normalization & Pre-Write Guard:**
    *   Path normalization strips leading `./` or `../` segments *only* when immediately preceding a leading `assets/` root prefix, and then rejects any remaining `..`, backslashes, `blob:`, `data:`, `file:`, or non-`assets/` paths.
    *   Serialization reads image paths strictly from `data-asset-src` (never `img.src`), omits synthetic `data-guardian="true"` spacers and transient `.is-uploading` placeholders, and runs a hard pre-write assertion rejecting any `blob:`, `data:image/`, `javascript:`, or OS absolute path (`file://`, `C:\`).
    *   Legacy `v1.0.8` fidelity: preserves 1:1 blank spacing lines, single-line boundary-aware Cron/glob/dunder inline emphasis rules (`*/15 * * * *`, `/var/log/*.log`, `env__prod_01`), and never auto-saves untouched legacy notes on open.

### 3. Constrained `contenteditable` Engine, Islands, Undo & Clipboard Dispatch

```text
[Sticky OneNote Ribbon: Heading | B I U S `Code` Link | Fg / Bg | Lists / Todo / Quote | Table | Code | Divider | Image | WebP/PNG]
----------------------------------------------------------------------------------------------------------------------------------
<div class="note-editor-root" contenteditable="true">
  <p>Editable flow text with <strong>bold</strong> and <mark data-bg="yellow">highlight</mark></p>
  <p class="note-guardian" data-guardian="true"><br></p>   <-- Synthetic caret guard (omitted on serialize)
  <div class="note-island note-code-island" contenteditable="false">
      [Lang select] [Copy]  |  Unfocused: <pre><code class="syntax-code">  |  Focused: <textarea>
  </div>
  <p class="note-spacer"><br></p>                          <-- Intentional user blank line (preserved 1:1)
  <div class="note-island note-table-island" contenteditable="false">
      <table class="notion-table"> (per-cell contenteditable="true" + in-place +Row/+Col/-Row/-Col) </table>
  </div>
  <p class="note-guardian" data-guardian="true"><br></p>
  <figure class="note-island note-image-island" contenteditable="false" data-align="center">
      <img data-asset-src="assets/2026-12/..." width="520" data-w="1920" data-h="1080" draggable="false">
      [Resize Corner Handle + Floating Bar on Single-Click; Lightbox on Double-Click]
  </figure>
  <p class="note-guardian" data-guardian="true"><br></p>
</div>
```

*   **Explicit DOM Range Formatting (No `document.execCommand`):** All ribbon and keyboard formatting (`Ctrl+B`, `Ctrl+I`, `Ctrl+U`, `Ctrl+E`, text color, highlight, heading/list/quote conversion, link insertion) uses explicit DOM `Selection` / `Range` helpers operating per text-node slice inside editable flow blocks (skipping isolated islands and inline `<code>`, and replacing conflicting `data-fg`/`data-bg` tokens cleanly rather than nesting them). Ribbon `<select>` and color-picker controls save the active `Range` on `mousedown` and restore it before applying edits.
*   **Unified Block Insertion & CJK IME Guard:** The top ribbon, `/` slash palette, and Markdown typing shortcuts (`# `, `## `, `### `, `- `, `1. `, `[] `, `> `, `---`, ```` ``` ````) share one insertion/conversion entry point. All `/` and live Markdown triggers are gated against IME composition (`compositionstart`/`compositionend` + `isComposing`) so Traditional Chinese / Cantonese candidate selection never misfires. When the query after `/` matches zero slash commands (e.g., `/etc/nginx`), the palette closes immediately so `Enter` behaves normally.
*   **Guardian Spacers & Boundary Bridges:** Synthetic `<p class="note-guardian" data-guardian="true"><br></p>` spacers are maintained before leading islands, after trailing islands, and between adjacent islands; typing or pasting into a guardian removes `data-guardian` and promotes it to a normal paragraph. Keydown handlers bridge `ArrowUp` / `ArrowDown` / `Backspace` / `Delete` across island boundaries and handle cross-island range deletions atomically.
*   **50-Step Canonical Snapshot Undo/Redo & Structured Carets:** Snapshots store canonical sanitized HTML (with `img[src]` stripped, `.is-uploading` omitted, and code/table island control values synced to canonical markup/attributes) rather than raw live `innerHTML`. On Undo/Redo, a single rehydration pass rebinds island handlers and re-observes images via the viewport loader (reusing cached ObjectURLs). Carets are encoded structurally as `{ kind: 'flow', blockIdx, charOffset }` (resolved via `TreeWalker(SHOW_TEXT)` inside the block), `{ kind: 'table', blockIdx, row, col, charOffset }`, or `{ kind: 'code', blockIdx, selStart, selEnd }`.
*   **`Rich (formerly Blocks) ↔ Raw .md` Toggle:** Switching `Rich → Raw` serializes canonical Markdown directly. Switching `Raw → Rich` runs the full 3-step parse, sanitize, and island-hydration pipeline so raw edits cannot bypass XSS protection or corrupt islands.
*   **Smart Clipboard Intent Classification & Dispatch:** The pure classifier inspects clipboard payloads in strict priority order, and the editor dispatches the result:
    1.  **Spreadsheet Table:** If `text/html` contains a non-nested data `<table>` with spreadsheet metadata (Excel/Calc) or multi-cell text grid (not a single-image wrapper or Outlook layout table), import as a clean table island rather than taking Excel's fallback `image/png`.
    2.  **Multi-Image Paste:** Otherwise, if clipboard items contain one or more `image/*` blobs (Snipping Tool, browser copy-image, multi-image file copy), ingest **all** image items sequentially.
    3.  **Rich HTML Paste:** Otherwise, if `text/html` is present (web page, OneNote, Word, Outlook), sanitize via the per-tag allowlist; strip remote `http(s)` images and blocked `file://`, Windows drive (`C:\`), or UNC (`\\`) image paths with a clear user warning toast; convert inline `data:image/*` blobs through the media ingest pipeline so Base64 never enters the note.
    4.  **Plain Text Paste:** Normalize line endings, BOM, NBSP, and tabs while preserving blank lines and Cron/glob safety.

### 4. 205 MB Media Pipeline, Ref-Counted Viewport Windowing & Mid-Upload Safety

```text
Image Paste / File Drop / File Picker
   ├── Immediate (<50 ms, main thread):
   │     Insert <figure class="note-image-island is-uploading"> placeholder tagged with (targetFilename, editSessionId)
   │
   └── Background Sequential Pipeline (per image):
         1. Reject SVG (MIME check + content sniff for <svg / <?xml -> error toast, never stored or rasterized)
         2. Compress (default WebP 0.85, max 2560px; skipped if lossless PNG toggle ON):
              file:// baseline: main-thread <canvas>.toBlob('image/webp', 0.85) -> original PNG fallback
              http(s) optimization: Blob-URL OffscreenCanvas Worker (try/catch + onerror -> main-thread fallback)
         3. SHA-256 Dedup (crypto.subtle.digest):
              Check workspace-UUID-keyed hash cache -> verify assetExists() on disk -> reuse existing path if present
         4. Isolated Asset Write Queue (capturing active assets handle before queueing):
              Write atomically to assets/YYYY-MM/img_YYYYMMDD_HHMMSS_<rand4>.<ext>
         5. Session-Scoped Completion:
              ├─ If still on same (targetFilename, editSessionId): hydrate figure with data-asset-src & natural w/h
              └─ If switched notes mid-upload: leave newly opened note untouched; toast saved assets/... path
```

*   **Ref-Counted Viewport Windowing (< 250 MB Active RAM):**
    *   `LocalStorageService` owns ObjectURL lifetime exclusively via ref-counted `acquireAssetUrl(relPath)` and `releaseAssetUrl(relPath)` (calling `URL.revokeObjectURL` only when `refCount` reaches `0`), plus bulk `revokeAssetUrls()` on note/workspace switch. This guarantees that evicting an off-screen SHA-256 deduplicated image never revokes the URL still displayed by an on-screen duplicate.
    *   Every `<img>` uses `decoding="async"` and `height: auto; max-width: 100%`, reserving vertical height via CSS `aspect-ratio: <data-w> / <data-h>` (and a safe placeholder min-height for legacy images without stored dimensions; on first `img.onload`, legacy images apply `naturalWidth`/`naturalHeight` to inline CSS `aspect-ratio` in memory without setting the note dirty).
    *   An `IntersectionObserver` (500px vertical margin, max 4 concurrent reads) drives acquisition and releases the least-recently-visible off-screen images past a **28-image LRU cap**.
*   **Image Interactions & `file://`-Safe Copy Image:**
    *   **Single-click:** Selects the image island, reveals the corner drag-resize handle (`draggable="false"`, pointer capture, clamped `120px`..page width) and a compact floating bar (`25%`, `50%`, `75%`, `100%`, `Left`, `Center`, `Right`, `Caption`, `Copy Image`, `Zoom`, `Remove`).
    *   **Copy Image:** Reads the underlying asset file via `storage.readAssetBlob(relPath)`, transcodes WebP to PNG via `createImageBitmap` + `<canvas>.toBlob('image/png')` before calling `navigator.clipboard.write`, and falls back to triggering a PNG download + toast if clipboard write is rejected (e.g., under `file://`).
    *   **Double-click / Zoom:** Opens a read-only full-screen Lightbox overlay (`Fit` / `100%`, caption, download, `Esc` and `mousedown`-on-backdrop close—explicitly scoped as a read-only exception to the `v1.0.7` non-backdrop-dismissible form-modal policy).
*   **Append-Only Safety & Fail-Closed Manual Cleanup:**
    *   Removing an image from a note only removes the DOM `<figure>` (preserving Undo and cross-note shared references).
    *   **Clean Unused Assets** (orchestrated by `js/notes.js`, non-backdrop-dismissible modal) drains both write queues, refuses to run while uploads are in progress, flushes the active note, scans all `notes/**/*.md` matching `(?:\.?\/)?assets\/[a-zA-Z0-9._\/-]+` normalized through `normalizeAssetPath()`, **fails closed** (aborts deletion) if any `.md` file cannot be read, previews orphan count, reclaimable MB, and filenames (warning that Undo history for deleted files will be cleared), and deletes only after explicit confirmation.

### 5. Cached Note Tree, Workspace-UUID Full-Text Index, Recovery & Lifecycle Ownership

*   **Cached Note Tree (Zero Rescan on Save):** `LocalStorageService` lazily initializes an in-memory note tree on the first `listNotesTree()` call (bounded concurrency of 16 parallel `getFile()` reads) and patches single entries in O(1) on create/write/rename/move/delete without rescanning `notes/`. The sidebar patches only the active note row in place (< 10 ms, preserving scroll position), and `listNotes()` delegates directly to the cached tree. A manual **Refresh** button forces a full rescan for external disk edits.
*   **Sidebar Scaling, Workspace UUID & Full-Text Search:**
    *   Sidebar width is user-resizable via a drag splitter (`200px`–`440px`, persisted in `localStorage`), alongside persisted per-workspace folder collapse state, folder page counts, **Collapse All**, and **Reveal Active**.
    *   `data.json` persists a generated `meta.workspaceId` UUID (eliminating collisions between identically named folders).
    *   One unified cache database (`opsdesk_notes_index`, v1, separate from `sysadmin-ops-desk-handles`) stores `notes_fts` (keyed by `[workspaceId, path]`) and `asset_hashes` (keyed by `[workspaceId, sha256]`). An in-memory `Map` serves as the primary runtime store with best-effort IndexedDB persistence so `file://` opaque-origin IDB rejection never breaks search or dedup.
    *   On workspace connect, unchanged files (matching disk `size` + `lastModified`) skip re-reading; new/modified notes index in idle slices of 20 files while filename/path matches work immediately. Rename, move, delete, and folder delete prune/update `notes_fts` immediately. Both sidebar search and `Ctrl+P` Quick Open return filename matches plus content snippets.
*   **Debounced Status, Auto-Save & In-Place Failure Recovery:**
    *   Word/block counters run on a 600 ms trailing debounce; auto-save runs on a 1,000 ms debounce (flushing immediately on `Ctrl+S`, note switch, and module deactivate).
    *   On write failure (e.g., `NotAllowedError`), the note remains dirty, a persistent red toolbar banner appears with **Retry**, in-place **Re-authorize** (calling `storage.requestWritePermission()` without remounting or clearing `#module-mount`), and **Download .md**, while `beforeunload` warns if edits or uploads are pending.
*   **Lifecycle & `ctx.onCleanup` Ownership Matrix:**

| Resource | Owner | On Note Switch | On `onDeactivate` (Tab Switch) | On `ctx.onCleanup` (Workspace Switch) |
| :--- | :--- | :--- | :--- | :--- |
| `IntersectionObserver` & active LRU refs | `NotesMedia` | Disconnect observer; `storage.revokeAssetUrls()` | Disconnect observer; `storage.revokeAssetUrls()` | `NotesMedia.destroy()` (disconnect + revoke) |
| Lightbox overlay & capture-phase `Esc` (supersedes `index.html:854`) | `NotesMedia` | Close & remove overlay/listener | Close & remove overlay/listener | `NotesMedia.destroy()` |
| HTTP-only WebP Worker & script Blob URL | `NotesMedia` | Keep warm | Keep warm | `worker.terminate()` + `URL.revokeObjectURL(workerUrl)` |
| `Ctrl+P` Quick Open listener | `js/notes.js` | Keep bound (gated on `activeModuleId === 'notes'`) | Close modal if open | Remove `document` listener via `ctx.onCleanup` |
| `beforeunload` dirty/upload guard | `js/notes.js` | Keep while dirty/uploading | Keep while dirty/uploading | Remove `window` listener & reset pending counter |
| Idle 20-file FTS indexing loop | `js/notes.js` | Continue for same workspace | Continue for same workspace | Cancel via `AbortController`/generation token |
| Editor popovers, format/slash listeners & Undo stack | `NotesEditor` | Close popovers; reset stack for new note | Close popovers; flush save | `NotesEditor.destroy()` via `ctx.onCleanup` |

## Alternatives Considered

### Alternative A: Store Notes as `.html`-Only (`notes/*.html`)

*   **Pros:** Direct DOM-to-file round-trip without Markdown serialization; files can be opened directly in a web browser for viewing.
*   **Cons:** Breaks existing `js/storage.js` file handling (`sanitizeNoteFilename` appends `.md`; `listNotesTree` filters `.md`), breaks `js/dashboard.js` recent-notes integration, destroys `Raw .md` editing and external Markdown tool readability (VS Code, Obsidian, GitHub, `grep`), inflates text file size 2–4×, and prevents clean rollback to `v1.0.8` (all `.html` notes would disappear if downgraded).
*   **Reason for Rejection:** Rejected in favor of keeping `notes/**/*.md` with a strict semantic HTML allowlist to preserve portability, existing storage APIs, and rollback safety.

### Alternative B: Dual-Format Storage (`notes/*.md` + `notes/*.html`)

*   **Pros:** Allows legacy `.md` notes to remain untouched while new rich notes save as `.html`.
*   **Cons:** Introduces split-brain drift when external tools edit `.md` files, creates sidebar filename collisions because the sidebar strips file extensions, doubles rename/move/delete code paths in `js/storage.js`, and permanently doubles parser and maintenance surface.
*   **Reason for Rejection:** Rejected because maintaining two parallel note formats adds permanent complexity without solving any problem that semantic HTML-in-Markdown cannot handle.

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
*   **Reason for Rejection:** Rejected by author (Edmund KO): author chose to deliver the complete single-column OneNote rich-text WYSIWYG rewrite in one release, mitigating maintenance risk via strict 6-file modular decomposition, explicit Range helpers (no `execCommand`), and automated regression coverage.

### Alternative F: Keep Lossless PNG as Default Screenshot Format

*   **Pros:** Zero re-encoding step on paste and bit-for-bit original pixel fidelity for small terminal text.
*   **Cons:** Uncompressed HiDPI screenshots (2–5 MB each) keep a 205 MB library large on disk, slow File System Access writes and cloud-sync folders, and increase read/decode I/O.
*   **Reason for Rejection:** Rejected by author (Edmund KO): default WebP compression (0.85 quality, max 2560px) cuts library size by ~60–75%, while a lossless PNG toggle in the ribbon preserves exact fidelity whenever needed.

### Alternative G: Auto-Delete `assets/` Files When Removing an Image or Deleting a Note

*   **Pros:** Automatically reclaims disk space without manual maintenance.
*   **Cons:** Immediately breaks `Ctrl+Z` Undo after deleting an image block and risks destroying images referenced by another note (especially after SHA-256 deduplication or duplicating a note).
*   **Reason for Rejection:** Rejected by author (Edmund KO): replaced with append-only writes during normal editing plus a fail-closed manual **Clean Unused Assets** scanner with explicit preview confirmation.

### Alternative H: Defer Full-Text Search & Orphan Cleanup to a Later Version

*   **Pros:** Reduces initial release scope.
*   **Cons:** Filename-only filtering is insufficient for navigating 300–800 notes in a 205 MB library, and append-only image handling requires a built-in cleanup path from day one.
*   **Reason for Rejection:** Rejected by author (Edmund KO): both cached full-text search (`Ctrl+P` + sidebar) and manual orphan asset cleanup are required in this release.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy (Vault Heap Isolation):**
    *   Because unlocked host passwords sit in the same JS runtime heap, strict per-tag HTML sanitization runs on both clipboard paste and file load (including `Raw → Rich` switches), stripping scripts, event handlers, raw `style=`, DOM-clobbering attributes (`id`, `name`, `class`, `contenteditable`), and remote `http(s)` images.
    *   `image/svg+xml` is strictly rejected on asset ingestion by both MIME type and content sniffing (`<svg` / `<?xml`).
    *   No `blob:`, `data:image/`, `javascript:`, or OS-specific absolute paths (`file://`, `C:\`) may ever pass the pre-write Markdown guard.
*   **Performance & Memory Budgets (205 MB / 600+ Pages):**
    *   Typing latency `< 8 ms`, page switch `< 120 ms`, paste-to-placeholder `< 50 ms`, sidebar patch `< 10 ms`, active decoded image RAM `< 250 MB` (enforced by 28-image ref-counted LRU windowing and `decoding="async"`).
    *   `file://` zero-build constraint: main-thread `<canvas>.toBlob('image/webp', 0.85)` serves as the `file://` baseline (Blob-URL Worker enabled only on `http:`/`https:` origins), and in-memory `Map` stores guarantee full functionality if `file://` opaque-origin IndexedDB or clipboard APIs reject.
*   **Rollout & Rollback Safety:**
    *   Zero-migration in-place upgrade: all existing `v1.0.8` `notes/*.md` files and flat `assets/img_...png` paths open without modification until edited.
    *   Rollback to `v1.0.8` opens every note and `assets/...` image without data loss; any allowlisted `<span data-fg>`, `<mark data-bg>`, or `<figure>` tags degrade to harmless inline HTML/text until re-opened in the new version.

## Additional Resources

*   Project constraints: `.agent/rules/project-rules.md`
*   Architecture & release history: `docs/CONVERSATION_CONTEXT.md`

## Future Improvements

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
        3. `js/notes-islands.js`
        4. `js/notes-media.js`
        5. `js/notes-editor.js`
        6. `js/notes.js`
    *   Bump `APP_VERSION` and `#app-version-pill` from `1.0.8` to `1.0.9`.

#### 2. `js/storage.js` (Modify)

*   **Type / Scope:** Local File System Access API persistence layer (`LocalStorageService`).
*   **Rationale & Proposed Changes:** Eliminate full-directory rescans during auto-save, isolate heavy screenshot writes from `data.json`/`.md` writes, fix multi-paste filename races, shard new assets by month, block SVG storage, centralize ref-counted ObjectURL lifecycle, support in-place write re-authorization, and expose workspace UUID + asset primitives. (Note: `js/dashboard.js` requires no edits because it already delegates to `storage.listNotes()` → `listNotesTree()` and ignores `notes:updated` when inactive.)
    *   **Cached Note Tree (`_notesTreeCache`):**
        *   Keep `_notesTreeCache = null` initially and clear it on `_mountHandle()` (so lazy initialization preserves Check 6's unreadable-file walk).
        *   Update `listNotesTree({ force = false } = {})` to return the cached `{ folders, notes }` unless `force === true` or cache is `null`; perform initial walk with bounded concurrency (`16` concurrent `handle.getFile()` calls).
        *   Patch `_notesTreeCache` in place inside `writeNote` (reading disk `size`/`lastModified` via one `handle.getFile()` so FTS skip-checks match on reload), `createNote`, `renameNote`, `moveNote`, `deleteNote`, `createFolder` (inserting every ancestor segment for nested paths like `'a/b'`), and `deleteFolder` (pruning all descendant folders and notes). Always preserve both `path` and `filename` on cached note items for `js/dashboard.js` compatibility, and emit `notes:updated` with `{ action, path, oldPath, size, lastModified }`.
    *   **In-Place Permission Re-Authorization:**
        *   Add `requestWritePermission()` calling `await this.rootHandle.requestPermission({ mode: 'readwrite' })` in place without calling `_mountHandle()` or emitting `workspace:connected` (preventing `kernel.resetViews()` from wiping unsaved editor state).
    *   **Isolated Asset Write Queue, Monthly Sharding & Strict SVG Block:**
        *   Add `_assetWriteChain = Promise.resolve()`, `_activeAssetWrites = 0`, and `_enqueueAssetWrite(fn)` separate from `_writeChain`; capture `const assetsRoot = this.assetsHandle` before queueing to prevent cross-workspace writes on workspace switch, and add `drainWriteQueues()` awaiting both `_writeChain` and `_assetWriteChain`.
        *   Guard global `storage:saved` events so `_assetWriteChain` completion does not clear `#save-status-pill` while `_writeChain` is still active.
        *   Remove `'image/svg+xml': 'svg'` from `_mimeToExt()`; in `saveAsset(blob, explicitFilenameOrOptions = '')` (supporting both legacy string `explicitFilename` and `{ explicitFilename, shardByMonth = true }` options), reject `image/svg+xml` by both MIME type and leading-byte content sniff (`<svg` / `<?xml`).
        *   Move unique filename generation **inside** `_enqueueAssetWrite()` using monthly shards `assets/YYYY-MM/img_YYYYMMDD_HHMMSS_<rand4>.<ext>` (creating `YYYY-MM` on demand), while keeping `resolveAssetUrl()` backward-compatible with legacy flat `assets/img_...png` paths.
    *   **Ref-Counted ObjectURLs & Asset Primitives:**
        *   Upgrade `_assetUrlCache` entries to `{ url, refCount }` and add `acquireAssetUrl(relativePath)` / `releaseAssetUrl(relativePath)` (revoking only when `refCount <= 0`), keeping `resolveAssetUrl()` as a compatible wrapper and `revokeAssetUrls()` for bulk teardown.
        *   Add `readAssetBlob(relativePath)`, `assetExists(relativePath)`, `listAssetsRecursive()` (`[{ path, size, lastModified }]` across `assets/` and `assets/YYYY-MM/`), and `deleteAsset(relativePath)` (strictly scoped inside `assetsHandle`, rejecting `..`).
    *   **Workspace UUID, Settings & Version Sync:**
        *   Generate and preserve a persistent `meta.workspaceId` UUID and `settings.notesImageFormat` (`'webp' | 'png'`, default `'webp'`) inside both `_createDefaultData()` (`storage.js:74-79`) and `_normalizeData()`. Add `getWorkspaceId()`.
        *   Update `'1.0.8'` to `'1.0.9'` at both `storage.js:69` and `storage.js:128`.

#### 3. `js/notes-schema.js` (Create)

*   **Type / Scope:** Pure zero-dependency HTML sanitizer, theme token registry, and URL/path/SVG security guard (`window.NotesSchema`).
*   **Rationale & Proposed Changes:** Provide the single security boundary protecting `storage._vaultSecrets` in memory from pasted or loaded XSS and blocking raw styles, DOM clobbering, and unsafe asset/link URLs.
    *   Export `FG_TOKENS` (`['red', 'amber', 'green', 'blue', 'purple', 'muted']`) and `BG_TOKENS` (`['yellow', 'green', 'blue', 'pink', 'amber']`).
    *   Export `normalizeAssetPath(rawPath)`: strip leading `./` or `../` segments *only* when immediately preceding a leading `assets/` root prefix, then reject any remaining `..`, backslashes, `blob:`, `data:`, `file:`, `C:\`, or non-`assets/` strings (returning `null` if invalid).
    *   Export `isSafeLinkUrl(url)`: strip ASCII control characters before verifying `https:`, `http:`, `mailto:`, or `ssh:`.
    *   Export `isSvgBlobOrText(mimeType, headText)`: returns `true` for `image/svg+xml` or payloads beginning with `<svg` / `<?xml` containing `<svg`.
    *   Export `sanitizeHtml(rawHtml)`: uses browser `DOMParser` when available and a zero-dependency pure-JS tokenizer/tree sanitizer fallback when running in bare Node `vm`. Enforces a strict **per-tag** attribute allowlist (banning `id`, `name`, `class`, `style`, `contenteditable`, `<script>`, `<style>`, `<svg>`, `<iframe>`, `<object>`, `<embed>`, `<form>`, `<meta>`, `<link>`, and all `on*` attributes on untrusted input), validates `data-fg`/`data-bg`/`data-align` against enums, rejects remote `http(s)` `img[src]`, maps valid `assets/...` `img[src]` → `data-asset-src` with **no** `src` attribute, collects `data:image/*` blobs for media ingest, and records warnings for stripped `file://`, Windows drive (`C:\`), or UNC (`\\`) paths. Returns `{ html, warnings, dataImages }`.
    *   Export `assertCleanMarkdownForDisk(mdText)`: throws an error if any serialized Markdown image/link contains `blob:`, `data:image/`, `javascript:`, or `file://`.

#### 4. `js/notes-codec.js` (Create)

*   **Type / Scope:** Pure bidirectional Markdown ↔ canonical HTML codec and pure clipboard intent classifier (`window.NotesCodec`).
*   **Rationale & Proposed Changes:** Keep Markdown parsing/serialization and clipboard classification 100% pure (zero side effects or upward dependencies on `NotesMedia` or `NotesIslands`) so Node `vm` smoke tests verify round-trip fidelity directly.
    *   Export `parseMarkdownToCanonicalHtml(mdText, escapeHtml)`: returns `{ pageTitle, html, blockCount }`. Runs the 3-step pipeline: parses block Markdown and dynamic 3+ backtick fenced code blocks first (keeping raw code untouched), passes untrusted inline HTML fragments through `NotesSchema.sanitizeHtml()`, and emits canonical markup: `<p class="note-spacer"><br></p>` for intentional 1:1 blank lines, Cron/glob/dunder-safe inline emphasis, `<ul class="note-checklist"><li data-checked="true|false">`, GFM pipe tables (`<div class="note-island note-table-island" data-table-json="...">`), code placeholders (`<div class="note-island note-code-island" data-lang="..." data-code="...">`), and image figures (`<figure class="note-island note-image-island" data-align="..."><img data-asset-src="assets/..." alt="..." width="..." data-w="..." data-h="..."></figure>` with **no** `src` attribute).
    *   Export `serializeDomToMarkdown(pageTitle, rootEl)` (and pure `serializeCanonicalHtmlToMarkdown(pageTitle, canonicalHtml)` for Node `vm` round-trip testing): walks top-level blocks, omits `data-guardian="true"` spacers and `.is-uploading` placeholders, emits standard GFM by default and allowlisted semantic inline HTML (`<span data-fg>`, `<mark data-bg>`, `<u>`, `<figure data-align><img src="assets/..." ...></figure>`) only when rich attributes are present, reads image paths strictly from `data-asset-src` (captions from `alt`), and invokes `NotesSchema.assertCleanMarkdownForDisk()` before returning.
    *   Export `normalizeClipboardText(rawText)`, `parsePastedPlainTextToHtml(rawText, escapeHtml)`, and pure `classifyClipboardIntent({ html, plainText, imageFiles })`: returns `{ kind: 'excel-table' | 'images' | 'rich-html' | 'plain-text', ... }` using spreadsheet-table heuristics (non-nested `<table>` with spreadsheet metadata or multi-cell text grid, rejecting single-image wrappers and Outlook layout tables), Snipping Tool multi-image priority (all `image/*` blobs), and plain-text fallback.

#### 5. `js/notes-islands.js` (Create)

*   **Type / Scope:** Isolated non-`contenteditable` code/table widgets, guardian spacers, and hydration (`window.NotesIslands`).
*   **Rationale & Proposed Changes:** Prevent browser `contenteditable` from corrupting SysAdmin code snippets or mangling tables on `Backspace`, and provide one `hydrateIslands()` pass shared by note load, `Raw → Rich`, and Undo/Redo restore.
    *   `createCodeIsland({ lang, code }, callbacks)`: renders `<div class="note-island note-code-island" contenteditable="false">` with language `<select>`, verbatim `Copy` button, unfocused syntax-highlighted `<pre><code class="syntax-code">` (wrapping `window.SyntaxHighlighter`), and focus-to-edit `<textarea>` (`Tab` indent, `Ctrl+Enter` exit). Keeps `data-lang` and `data-code` synced for canonical snapshots and serialization.
    *   `createTableIsland({ rows }, callbacks)`: renders `<div class="note-island note-table-island" contenteditable="false">` with zebra-striped `<table class="notion-table">`, per-cell `contenteditable="true"` `<th>`/`<td>` (`Tab`/`Shift+Tab` navigation), and in-place `+ Row`, `+ Col`, `- Row`, `- Col` controls that mutate only the table DOM.
    *   `hydrateIslands(editorRoot, callbacks)`: upgrades parsed code/table island placeholders into live interactive widgets and binds checklist marker spans (`li[data-checked] > span.note-check-box[contenteditable="false"]`).
    *   `ensureIslandGuardians(editorRoot)`: enforces `<p class="note-guardian" data-guardian="true"><br></p>` before leading islands, after trailing islands, and between adjacent islands.

#### 6. `js/notes-media.js` (Create)

*   **Type / Scope:** 205 MB media pipeline, viewport LRU loader, image resize/floating bar, WebP→PNG copy, and Lightbox (`window.NotesMedia`).
*   **Rationale & Proposed Changes:** Keep active decoded image RAM under 250 MB, work cleanly under `file://`, prevent multi-paste/note-switch races, and deliver OneNote-grade image interaction.
    *   **Compression (`file://` Baseline + HTTP Worker Optimization):**
        *   `compressImageBlob(blob, { format: 'webp' | 'png', quality: 0.85, maxEdge: 2560 })`: rejects SVG immediately via `NotesSchema.isSvgBlobOrText()`; under `file:`, runs main-thread `createImageBitmap` + `<canvas>.toBlob('image/webp', 0.85)` (falling back to original PNG if unsupported); under `http:`/`https:`, attempts a lazily-initialized inline Blob-URL `OffscreenCanvas` Worker with `try/catch` + `onerror` fallback to main-thread `<canvas>`. Returns `{ blob, width, height }`.
    *   **Workspace-UUID SHA-256 Dedup:**
        *   `computeSha256Hex(blob)` via `crypto.subtle.digest('SHA-256', ...)` backed by an in-memory `Map` + best-effort IndexedDB store `asset_hashes` inside DB `opsdesk_notes_index` (v1, keyed by `[workspaceId, sha256]`), verifying `storage.assetExists(path)` before reusing a cached path.
    *   **Deterministic Session-Scoped Ingest:**
        *   `ingestImageBlobs(blobs, { targetFilename, editSessionId, insertPlaceholder, onHydrate, onSwitchNotice, onError, storage, format })`: inserts `<figure class="note-image-island is-uploading">` placeholders (< 50 ms), processes all blobs sequentially through compress → dedup → `storage.saveAsset()`, tracks `_pendingUploads`, and checks `(targetFilename, editSessionId)` on completion. If the user switched notes mid-upload, the file finishes saving to `assets/YYYY-MM/`, the newly opened note is never mutated, and `onSwitchNotice(savedRelPath)` toasts the saved path.
    *   **Ref-Counted Viewport Windowing (`createViewportLoader`):**
        *   `IntersectionObserver` (`root: scrollEl`, `rootMargin: '500px 0px'`) with max 4 concurrent `storage.acquireAssetUrl(relPath)` calls and a 28-entry LRU `Map` that evicts least-recently-visible off-screen images (`img.removeAttribute('src')` + `storage.releaseAssetUrl(relPath)`). On first `img.onload`, legacy images lacking `data-w`/`data-h` apply `naturalWidth`/`naturalHeight` to inline CSS `aspect-ratio` in memory without setting `_dirty = true`.
    *   **Image Selection, Resize, WebP→PNG Copy & Lightbox:**
        *   Single-click selects `<figure class="note-image-island">`, shows bottom-right corner drag-resize handle (`draggable="false"`, `setPointerCapture`, clamped `120px`..`.notion-page` width) and floating action bar (`25% / 50% / 75% / 100%`, `Left / Center / Right`, `Caption` editing `img[alt]` + `<figcaption>`, `Copy Image`, `Zoom`, `Remove`).
        *   `Copy Image` reads the asset via `storage.readAssetBlob(relPath)`, transcodes WebP→PNG via `createImageBitmap` + `<canvas>.toBlob('image/png')` before calling `navigator.clipboard.write`, and triggers a PNG download + toast fallback if clipboard write throws.
        *   Double-click (or `Zoom`) opens the read-only Lightbox overlay (`Fit / 100%`, caption, download, capture-phase `Esc` handler superseding `index.html:854`, and `mousedown`-on-backdrop close).
    *   **Explicit Teardown:** `destroy()` disconnects observers, closes Lightbox and removes capture `Esc` listener, terminates any HTTP WebP Worker, and revokes its script Blob URL.

#### 7. `js/notes-editor.js` (Create)

*   **Type / Scope:** Constrained OneNote-style `contenteditable` editor surface (`window.NotesEditor`).
*   **Rationale & Proposed Changes:** Provide fast native typing, cross-paragraph selection, OneNote ribbon formatting, 50-step canonical snapshot Undo/Redo, IME-safe `/` and Markdown shortcuts, and paste/drop dispatch without `document.execCommand`.
    *   **Sticky Formatting Ribbon:** Controls for Block Type (`Normal`, `H1`, `H2`, `H3`, `Quote / Callout`), `B`, `I`, `U`, `S`, `` `Code` ``, `Link`, Text Color (`data-fg`), Highlight (`data-bg`), Bullet / Numbered / Checklist, Table, Code Block, Divider, Insert Image (file picker), and `WebP / PNG` toggle. Saves active `Range` on `mousedown` and restores before applying edits.
    *   **Explicit DOM Range Helpers & Boundary Handling:** `toggleInlineTag(tagName, attrObj)` operates per text-node slice inside editable flow blocks (skipping islands and `<code>`, replacing conflicting color tokens); `setBlockType(targetType)` and `insertOrConvertBlock(type, payload)` are shared by ribbon, `/` palette, and Markdown shortcuts; atomic cross-island range deletion and boundary keydown bridges (`ArrowUp`/`ArrowDown`/`Backspace`/`Delete`).
    *   **50-Step Canonical Snapshot Undo/Redo:** Debounced 350 ms typing snapshot + immediate snapshots before structural/ribbon/paste/island actions; stores `{ pageTitle, canonicalHtml, caret }` (stripping `img[src]` and `.is-uploading`, syncing island `data-*` values, encoding `caret` as `{ kind: 'flow' | 'table' | 'code', ... }` via `TreeWalker(SHOW_TEXT)`); restores via `rehydrateEditorRoot()` (`NotesIslands.hydrateIslands()` + `viewportLoader.observeAll()`).
    *   **CJK IME & Slash Guard:** Tracks `compositionstart`/`compositionend` (`_isComposing`) and checks `!e.isComposing && !this._isComposing && e.keyCode !== 229` on all `/` and Markdown live shortcuts (`# `, `## `, `### `, `- `, `1. `, `[] `, `> `, `---`, ```` ``` ````). Dismisses slash popover immediately when query matches zero items (e.g., `/etc/nginx`).
    *   **Paste & Drop Dispatch + Teardown:** Calls pure `NotesCodec.classifyClipboardIntent()` and dispatches table islands, multi-image `NotesMedia.ingestImageBlobs()`, sanitized rich HTML (with `file://` warning toasts and `data:image/*` extraction), or normalized plain text; supports drag-and-drop image files onto the canvas; exposes `destroy()` to detach listeners and popovers.

#### 8. `js/notes.js` (Modify)

*   **Type / Scope:** Thin `AppKernel` Notes module shell (~550 lines).
*   **Rationale & Proposed Changes:** Orchestrate lifecycle (`mount`, `onActivate`, `onDeactivate`, `ctx.onCleanup` per the Lifecycle Ownership Matrix), large-notebook sidebar, unified IndexedDB/in-memory FTS & `Ctrl+P`, fail-closed **Clean Unused Assets**, debounced saves, and in-place failure recovery.
    *   **Resizable Persisted Sidebar:** Drag splitter updating CSS variable `--notes-sidebar-width` (`200px`–`440px`, persisted in `localStorage` key `opsdesk_notes_sidebar_width`); persisted per-workspace folder collapse state in `localStorage` key `opsdesk_notes_collapsed_folders`; folder page counts; **Collapse All**, **Reveal Active**, **Refresh** (`listNotesTree({ force: true })`), and **Clean Unused Assets** buttons.
    *   **Incremental Sidebar Patch (< 10 ms):** On `flushEditorSave()`, patch only the active note row's size/timestamp in place without rebuilding the tree or losing scroll position.
    *   **Unified IndexedDB + In-Memory Full-Text Search & `Ctrl+P` Quick Open:** Shared DB helper opening `opsdesk_notes_index` (v1, stores `notes_fts` and `asset_hashes`) with primary in-memory `Map` fallback; warm `notes_fts` in idle slices of 20 files after mount (cancellable on workspace switch, skipping unchanged disk `size + lastModified`); update active note entry on save and prune/rename entries on `renameNote`, `moveNote`, `deleteNote`, and `deleteFolder`; gate `Ctrl+P` strictly on `kernel.activeModuleId === 'notes'`.
    *   **Fail-Closed Clean Unused Assets Modal:** Non-backdrop-dismissible modal that blocks while `_pendingUploads > 0`, awaits `storage.drainWriteQueues()`, flushes active note, scans all `notes/**/*.md` matching `(?:\.?\/)?assets\/[a-zA-Z0-9._\/-]+` normalized via `NotesSchema.normalizeAssetPath()`, aborts if any `.md` file fails to read, diffs against `storage.listAssetsRecursive()`, previews orphan count/MB/filenames with an Undo-clear warning, and deletes confirmed orphans via `storage.deleteAsset()`.
    *   **Debounced Status, Auto-Save, `Rich ↔ Raw .md` & In-Place Recovery:** 600 ms debounced word/block counter; 1,000 ms auto-save debounce (flushing on `Ctrl+S`, note switch, deactivate); `Rich (formerly Blocks) ↔ Raw .md` mode toggle (running full parse + sanitize + hydrate on `Raw → Rich`); persistent red error banner on `writeNote()` failure preserving `_dirty = true` with **Retry**, in-place **Re-authorize** (`storage.requestWritePermission()` → retry save), and **Download .md**; `beforeunload` listener registered cleanly and removed in `ctx.onCleanup`.

#### 9. `style.css` (Modify)

*   **Type / Scope:** Light (Warm Paper & Forest Teal) and Dark (Slate-Forest) stylesheets.
*   **Rationale & Proposed Changes:**
    *   Define Light and Dark CSS variables for all 6 text colors (`--note-fg-red`, `--note-fg-amber`, `--note-fg-green`, `--note-fg-blue`, `--note-fg-purple`, `--note-fg-muted`) and 5 highlights (`--note-bg-yellow`, `--note-bg-green`, `--note-bg-blue`, `--note-bg-pink`, `--note-bg-amber`) checked for contrast on both `--bg-sheet` and `--table-stripe-bg`.
    *   Replace hardcoded `248px` `.notes-layout` sidebar track (`style.css:1601`) with `var(--notes-sidebar-width, 248px)` while preserving existing responsive breakpoints (`style.css:2862-2864, 2941-2944`).
    *   Restore cell padding on `.notion-table th, .notion-table td` (replacing `padding: 0` at `style.css:2297`) while preserving `.notion-table tbody tr:nth-child(even)` (required by Check 14).
    *   Extend code-block focus visibility (`style.css:2188-2194`) to `.note-code-island.is-focused` / `.note-code-island:not(.is-focused)`.
    *   Add styles for sticky `.notes-ribbon`, `.note-editor-root`, `.note-checklist`, `.note-island`, `.note-image-island` (`height: auto; max-width: 100%`, placeholder min-height, selection outline, corner resize handle, floating action bar, `.is-uploading` state), `.note-lightbox-overlay`, `.notes-sidebar-resizer`, `.notes-error-banner`, and `.notes-quick-open-modal`.

#### 10. `tests/smoke-test.js` (Modify)

*   **Type / Scope:** Zero-dependency Node regression test suite.
*   **Rationale & Proposed Changes:**
    *   Update `createSandbox()`: bump `kernel.version` to `'1.0.9'`, add `arrayBuffer()` and `size` to `FakeBlob`, capture registered modules in `AppKernel.registerModule()`, and load `js/notes-schema.js`, `js/notes-codec.js`, `js/notes-islands.js`, `js/notes-media.js`, `js/notes-editor.js`, and `js/notes.js` in order.
    *   Update **Check 7** regex to `/^assets\/\d{4}-\d{2}\/img_\d{8}_\d{6}_[a-z0-9]{4}\.(png|webp)$/` and add an explicit backward-compatibility check resolving a legacy flat `assets/legacy.png` path.
    *   Update **Check 14** DOM/CSS assertions for the 5 new `<script defer>` tags and `--note-fg-*`/`--note-bg-*` tokens (keeping `.notion-table tbody tr:nth-child(even)` green).
    *   Migrate **Check 15** to `window.NotesCodec` (verifying 1:1 blank spacing lines, Notepad CRLF/BOM/NBSP paste, and Cron/glob/dunder inline safety without retaining a duplicate legacy block parser).
    *   Add **Checks 17–21** (all pure-JS in Node `vm`; full browser `DOMParser` XSS runs in Playwright E2E):
        *   **Check 17:** `NotesSchema` pure-JS XSS sanitizer (strips `<script>`, `<img onerror>`, `<svg onload>`, `javascript:`, `id`/`class`/`style`/`contenteditable`, remote `http(s)` `<img>`, blocks `image/svg+xml` MIME + content sniff, and verifies `normalizeAssetPath` `../assets/` precedence).
        *   **Check 18:** `NotesCodec` canonical `.md` round-trip via `serializeCanonicalHtmlToMarkdown` (semantic colors, highlights, underline, checklists, sized/aligned `<figure>`, `data-guardian="true"` omission, `v1.0.8` blank spacers, and pre-write rejection of `blob:`/`data:image/`/`file://`).
        *   **Check 19:** Pure clipboard intent classifier (Excel data `<table>` + `image/png` → `'excel-table'`; Outlook layout table → `'rich-html'`; Snipping Tool multi-image → `'images'` with all blobs; OneNote `file://` warning; Notepad plain text).
        *   **Check 20:** `LocalStorageService` lazy `_notesTreeCache` O(1) patching (zero rescan on `writeNote`, ancestor `createFolder`, descendant `deleteFolder`, `filename` parity), `meta.workspaceId` UUID persistence, in-place `requestWritePermission()` without emitting `workspace:connected`, ref-counted `acquireAssetUrl`/`releaseAssetUrl`, parallel `saveAsset()` monthly uniqueness + string arg compatibility, SVG rejection, and `listAssetsRecursive()`/`deleteAsset()`.
        *   **Check 21:** Session-scoped async upload isolation (switching notes mid-upload never mutates the new note, `.is-uploading` omitted from serialization), failed `writeNote()` preserving `_dirty === true`, and fail-closed **Clean Unused Assets** aborting on an unreadable `.md` file.

#### 11. `.agent/rules/project-rules.md`, `README.md` & `docs/CONVERSATION_CONTEXT.md` (Modify)

*   **Type / Scope:** Workspace rules, project documentation, and agent context ledger.
*   **Rationale & Proposed Changes:** Update Rule #2 in `.agent/rules/project-rules.md` to reflect monthly sharded WebP/PNG assets (`assets/YYYY-MM/img_YYYYMMDD_HHMMSS_<rand4>.<ext>`, keeping legacy flat `assets/` readable); update `README.md` and `docs/CONVERSATION_CONTEXT.md` with the 6-module Notes architecture, `v1.0.9` version bump, settled decisions, 21 smoke tests, and release timeline.

### Verification Plan

*   **Automated Regression Suite (Mandatory):** Run `node tests/smoke-test.js` — all 21 checks must pass (`exit code 0`), including syntax validation of all JS files and inline `index.html` scripts, zero external CDN/URL check in `style.css`, and all security/codec/storage invariants.
*   **Headless Chromium E2E & Visual Verification (Uncommitted Temporary Playwright Script — Zero Repo npm Deps):**
    *   Verify all 5 CUJs end-to-end across both Light and Dark themes with `0` console errors and `0` page errors:
        1. Real browser `DOMParser` XSS test suite (pasting Outlook/web HTML with `<script>`, `<img onerror>`, `<svg onload>`, `javascript:`, `id`/`style`/`contenteditable`, remote `<img>`) confirming zero execution and Vault heap safety.
        2. CJK IME composition simulation (`compositionstart`/`compositionend`) + `/` slash menu + `/etc/nginx` dismissal + cross-paragraph selection + `Ctrl+Z`/`Ctrl+Y` canonical snapshot undo (keeping code/table islands interactive) + ribbon highlight/color contrast in Light & Dark modes.
        3. Multi-image paste/drop → `< 50 ms` placeholder → WebP `assets/YYYY-MM/` save → single-click corner drag-resize & alignment → `Copy Image` WebP→PNG transcode → double-click Lightbox (`Esc` & `mousedown`-backdrop) → 40-image scroll with deduplicated images verifying ref-counted LRU cap (`<= 28` active ObjectURLs) and zero scroll jump.
        4. Excel data-table paste vs. Outlook layout-table paste, OneNote `file://` warning, and Notepad Cron/glob paste.
        5. 600-note tree benchmark confirming `writeNote()` patches sidebar in `< 10 ms` without rescanning `notes/`, persisted folder collapse + sidebar width across reload, `Ctrl+P` full-text search (gated to Notes tab), and fail-closed **Clean Unused Assets** preview + confirmed deletion.
        6. Untouched `v1.0.8` `.md` open (legacy image aspect-ratio backfill without `_dirty`), `Rich ↔ Raw .md` round-trip (synthetic guardians omitted), and simulated `NotAllowedError` triggering the persistent error banner + in-place **Re-authorize** preserving unsaved edits.
*   **Direct `file://` Compatibility Check:** Open `index.html` directly via `file://` in Chromium and confirm zero ES-module errors, clean main-thread `<canvas>` WebP compression, and graceful in-memory fallback if `file://` IndexedDB or clipboard APIs reject.

--------------------------------------------------------------------------------

*Drafted with EGM*
