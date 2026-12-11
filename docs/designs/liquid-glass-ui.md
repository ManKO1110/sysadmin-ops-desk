# Liquid Glass Web UI Redesign for SysAdmin Ops Desk

*   **Author:** SysAdmin Ops
*   **Status:** Draft
*   **Date:** 2026-12-11

--------------------------------------------------------------------------------

## Overview

SysAdmin Ops Desk currently uses a flat, opaque, high-contrast theme modeled on GitHub Dark and Light modes (`style.css`). This design proposes updating the visual system to a layered, translucent material style inspired by Apple's Liquid Glass (introduced across iOS 26 / macOS 26), built strictly with native CSS3 custom properties, `backdrop-filter`, specular rim highlights, and layered ambient gradients.

The redesign preserves all existing zero-dependency, 100% offline, local-first constraints and requires no changes to the JavaScript micro-kernel (`EventBus`, `AppKernel`), module DOM structures, or `data.json` storage schema.

## The Problem

The current flat theme separates navigation chrome, content containers, and floating overlays using opaque background fills and 1px solid borders. While readable, every surface sits on the same visual plane, making floating controls (modals, toasts, the Notes slash command menu, and the selection format bar) visually compete with dense operational data underneath.

Applying a Liquid Glass look to a sysadmin workstation introduces three concrete risks that must be solved in the design before writing CSS:

1.  **Readability loss in dense operational views:** Translucent surfaces over busy backgrounds reduce text contrast in IP tables, Kanban cards, and Markdown code blocks.
2.  **GPU compositing overhead:** Stacking `backdrop-filter: blur()` on dozens of repeating child elements (such as Kanban cards, inventory rows, or Notion-style note blocks) causes scroll jank and high GPU memory usage in Chromium.
3.  **Loss of offline/zero-dependency portability:** Relying on external web fonts, icon CDNs, or WebGL libraries violates the app's single-folder offline contract.

## Goals

*   **Layered Material Hierarchy:** Establish four distinct depth tiers (Ambient Canvas, Navigation Chrome, Content Surfaces, and Floating Overlays) using translucent fills, specular top-edge highlights, and calibrated blur radii.
*   **Dual-Mode Support:** Support both Dark Glass (default) and Light Glass modes through the existing `data-theme="dark|light"` attribute and `opsdesk_theme` persistence in `localStorage` and `data.json`.
*   **Contrast Compliance:** Maintain at least WCAG 2.1 AA contrast (`>= 4.5:1` for body text and monospace values, `>= 3:1` for large headings, icons, and interactive borders) across all four modules (`Dashboard`, `Tasks`, `Inventory`, `Notes`) in both Dark and Light modes.
*   **Bounded Compositor Cost:** Restrict `backdrop-filter` to non-repeating shell chrome and floating overlays (maximum 6 active blurred compositor layers visible at once) so scrolling stays smooth at 60 FPS on integrated GPUs.
*   **Accessibility Fallbacks:** Automatically degrade translucent glass to opaque, high-contrast surfaces when `@media (prefers-reduced-transparency: reduce)` is active, and disable glass sheen/transition animations when `@media (prefers-reduced-motion: reduce)` is active.
*   **Zero External Dependencies:** Implement the entire material system in `style.css` and `index.html` with no external libraries, CDNs, or build steps.

## Non-Goals

*   **Real-Time Optical Refraction Shaders:** No WebGL, Canvas 2D, or per-element SVG `<feDisplacementMap>` lens warping.
*   **JavaScript Module Logic Changes:** No changes to `js/dashboard.js`, `js/tasks.js`, `js/inventory.js`, `js/notes.js`, or `js/storage.js` behavior, event contracts, or `data.json` schema.
*   **Custom Wallpaper Uploads:** Users will not upload custom background images in this iteration; the ambient canvas uses pure CSS multi-stop radial gradients.
*   **Firefox/Safari Polyfills:** The app already requires Chromium-based browsers (Chrome, Edge, Brave) for the File System Access API (`window.showDirectoryPicker`), so `-webkit-backdrop-filter` and `backdrop-filter` are natively supported without polyfills.

## Open Questions

*   **Question 1:** Should Liquid Glass replace the existing flat Dark/Light themes outright, or should users have an opt-in surface style toggle (Flat vs. Liquid Glass) persisted in `localStorage` and `data.json`?
*   **Question 2:** In the Notes block editor (`js/notes.js`), should code blocks and raw Markdown source mode remain fully opaque inset surfaces to maximize code legibility, or use a lightly tinted translucent fill?

## Critical User Journeys (CUJs)

### CUJ 1: Switching Between Dark Glass and Light Glass Themes

*   **Given**: The user has SysAdmin Ops Desk open in Chromium with a mounted workspace folder.
*   **When**: The user clicks `#theme-toggle-btn` in `.topbar`.
*   **Then**: `document.documentElement.dataset.theme` switches between `dark` and `light`, all glass tokens (ambient canvas gradients, translucent surface tints, specular border highlights, and text colors) update immediately without flicker, and the selected theme persists across page reloads via `localStorage` (`opsdesk_theme`) and `data.json` (`settings.theme`).

### CUJ 2: Scanning High-Density Operational Views

*   **Given**: The user has at least 30 inventory hosts in `Inventory`, 20 cards across 3 Kanban columns in `Tasks`, and a multi-section runbook with code blocks and tables in `Notes`.
*   **When**: The user scrolls vertically through each module and drags a Kanban card between columns.
*   **Then**: All monospace IPs, hostnames, badges, and code snippets remain legible against their card surfaces, and scrolling/dragging maintains responsive frame pacing without blur-compositing stutter.

### CUJ 3: Interacting with Floating Glass Overlays

*   **Given**: The user is editing a runbook in `Notes` or managing an asset in `Inventory`.
*   **When**: The user opens a modal (`#modal-dialog`), triggers a toast notification (`.toast`), types `/` to open the floating slash menu, or selects text to reveal the floating selection format bar.
*   **Then**: The floating overlay renders above the underlying content with a frosted backdrop blur, bright 1px specular top/left rim highlight, and soft elevation shadow, visually separating controls from the content beneath.

### CUJ 4: Reduced Transparency and Reduced Motion Accessibility

*   **Given**: The user has OS-level "Reduce transparency" or "Reduce motion" enabled (or emulated in Chrome DevTools).
*   **When**: The user loads or navigates SysAdmin Ops Desk.
*   **Then**: All `backdrop-filter` rules are disabled, surface tokens switch to opaque high-contrast equivalents, and hover/sheen transitions are suppressed.

## Technical Plan (Architecture)

### Four-Tier Glass Material Hierarchy

Instead of applying `backdrop-filter` to every box, surfaces are grouped into four strict visual tiers defined via CSS custom properties in `:root` (Dark Glass) and `:root[data-theme="light"]` (Light Glass):

```text
+-------------------------------------------------------------------+
| Tier 0: Ambient Canvas (html, body, .app-shell)                   |
|   Static multi-stop CSS radial gradients (subtle cool slate/blue  |
|   in Dark mode; airy sky/pearl/lavender wash in Light mode).      |
|   No backdrop-filter.                                             |
+-------------------------------------------------------------------+
         |
         v
+-------------------------------------------------------------------+
| Tier 1: Shell Chrome (.topbar, .sidebar)                          |
|   Translucent glass fill + backdrop-filter: blur(20px)            |
|   saturate(180%) + 1px specular rim border + inset top highlight. |
+-------------------------------------------------------------------+
         |
         v
+-------------------------------------------------------------------+
| Tier 2: Content Surfaces (cards, panels, Kanban columns, tables)  |
|   Higher-opacity translucent fill (0.68-0.82) + subtle specular   |
|   inset highlight + soft drop shadow. NO backdrop-filter on       |
|   repeating child items (table rows, Kanban cards, note blocks).  |
+-------------------------------------------------------------------+
         |
         v
+-------------------------------------------------------------------+
| Tier 3: Floating Overlays (modals, toasts, slash menu, format bar)|
|   High-clarity glass fill + backdrop-filter: blur(28px)           |
|   saturate(200%) + crisp specular rim + deep ambient shadow.      |
+-------------------------------------------------------------------+
```

### CSS Token Architecture

All Liquid Glass styling is driven by semantic CSS variables added to `:root` and `:root[data-theme="light"]` in `style.css`:

*   **Ambient Canvas:** `--bg-canvas-gradient` (multi-stop radial gradient painted on `.app-shell` so translucent chrome has subtle tonal variation to refract).
*   **Glass Fills:** `--glass-chrome-bg`, `--glass-surface-bg`, `--glass-elevated-bg`, `--glass-overlay-bg`, `--glass-pill-bg`.
*   **Specular Rim & Borders:** `--glass-border`, `--glass-border-strong`, `--glass-highlight-inset` (e.g., `inset 0 1px 0 rgba(255, 255, 255, 0.14)` in dark mode and `inset 0 1px 0 rgba(255, 255, 255, 0.75)` in light mode).
*   **Blur & Saturation:** `--glass-blur-chrome: blur(20px) saturate(180%)`, `--glass-blur-overlay: blur(28px) saturate(200%)`.
*   **Geometry & Elevation:** Increase corner radii (`--radius-sm: 8px`, `--radius-md: 12px`, `--radius-lg: 18px`, `--radius-pill: 999px`) to match rounded Liquid Glass capsules, paired with layered soft shadows (`--shadow-glass-sm`, `--shadow-glass-lg`).

### Interactive Pill & Button Treatment

*   Topbar status pills (`.status-pill`, `.save-pill`, `.version-pill`), sidebar navigation items, and buttons (`.btn-primary`, `.btn-secondary`, `.icon-btn`) adopt capsule/squircle radii, inner top-edge specular highlights, and tinted translucent hover states.
*   Primary action buttons (`.btn-primary`) use a rich translucent accent fill with a bright top inset highlight so they remain unmistakable call-to-action controls in both Dark and Light Glass modes.

### Accessibility Fallback Rules

*   `@media (prefers-reduced-transparency: reduce)` overrides `--glass-chrome-bg`, `--glass-surface-bg`, `--glass-elevated-bg`, and `--glass-overlay-bg` to opaque solid colors and sets `--glass-blur-chrome: none` and `--glass-blur-overlay: none`.
*   `@media (prefers-reduced-motion: reduce)` disables hover lift transforms and smooth transitions.

## Alternatives Considered

### Alternative A: WebGL / Canvas 2D Refractive Glass Shader

*   **Pros**: Produces physically accurate edge refraction and dynamic caustics similar to native Apple Metal shaders.
*   **Cons**: Requires a rendering loop, DOM-to-texture synchronization (not natively possible for arbitrary HTML text/inputs without hacks), increases idle CPU/GPU draw, and breaks the zero-dependency simplicity of the workspace.
*   **Reason for Rejection**: Rejected by author: disproportionately complex and fragile for a local-first HTML/CSS/JS sysadmin tool.

### Alternative B: Inline SVG `<feDisplacementMap>` Optical Distortion on Cards

*   **Pros**: Pure browser-native SVG filter that can bend pixels behind an element in Chromium using `backdrop-filter: url(#glass-refract)`.
*   **Cons**: Non-standard behavior across Chromium versions when combined with scrolling containers, clips or glitches on dynamic resize, and degrades text crispness near edges.
*   **Reason for Rejection**: Rejected by author: high risk of visual artifacts on dynamic Kanban, table, and Notes layouts.

### Alternative C: Uniform `backdrop-filter: blur()` on Every Card, Row, and Note Block

*   **Pros**: Simpler CSS rules because every container shares a single `.glass` class.
*   **Cons**: Creates dozens of overlapping GPU compositing layers on large inventory tables and long Markdown notes, causing visible scroll stutter and muddy double-blurred text contrast.
*   **Reason for Rejection**: Rejected by author: violates performance and legibility goals for dense sysadmin workflows.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Performance & Latency**: Keep active `backdrop-filter` compositor surfaces capped at shell chrome (`.topbar`, `.sidebar`) and currently visible overlays (`.modal-dialog`, `.toast`, floating Notes menus). Do not apply `backdrop-filter` to `.kanban-card`, `tbody tr`, or `.note-block`.
*   **Accessibility & Contrast**: Text contrast on all glass surfaces must pass WCAG 2.1 AA (`>= 4.5:1` normal text, `>= 3:1` UI components) against the brightest and darkest regions of `--bg-canvas-gradient`.
*   **Rollout & Rollback**: Because all visual changes are localized to `style.css` and minor theme-label updates in `index.html`, reverting the redesign requires only restoring those two files with zero impact on user `data.json`, `notes/`, or `assets/`.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `style.css` (Modify)

*   **Type / Scope**: Core stylesheet (`c:\Users\ZX\Downloads\sysadmin-ops-desk\style.css`).
*   **Proposed Changes**:
    1.  **Theme Tokens (`:root` and `:root[data-theme="light"]`, lines 6–94)**:
        *   Add ambient canvas gradient tokens (`--bg-canvas-gradient`), translucent glass fill tokens (`--glass-chrome-bg`, `--glass-surface-bg`, `--glass-elevated-bg`, `--glass-overlay-bg`, `--glass-inset-bg`), specular border and inset highlight tokens (`--glass-border`, `--glass-border-hover`, `--glass-highlight-inset`), blur tokens (`--glass-blur-chrome`, `--glass-blur-overlay`), and layered glass shadow tokens (`--shadow-glass-sm`, `--shadow-glass-lg`).
        *   Update radius tokens (`--radius-sm: 8px`, `--radius-md: 12px`, `--radius-lg: 18px`) and tune dark/light text and accent tokens so contrast stays `>= 4.5:1` over the ambient canvas.
    2.  **App Shell & Ambient Canvas (lines 100–274)**:
        *   Apply `background: var(--bg-canvas-gradient)` to `.app-shell` with `background-attachment: fixed`.
        *   Update `.topbar` to use `background: var(--glass-chrome-bg)`, `backdrop-filter: var(--glass-blur-chrome)`, `-webkit-backdrop-filter: var(--glass-blur-chrome)`, bottom `--glass-border`, and inset highlight.
        *   Style `.brand-glyph`, `.version-pill`, `.status-pill`, and `.save-pill` as translucent glass capsules with specular top rim highlights.
    3.  **Sidebar Navigation (lines 275–442)**:
        *   Update `.sidebar` to use Tier 1 glass (`var(--glass-chrome-bg)` + `var(--glass-blur-chrome)`) with a subtle right specular border.
        *   Update active and hover nav items to use pill-shaped translucent fills with inset top sheen.
    4.  **Onboarding, Buttons, Inputs, Badges (lines 443–802)**:
        *   Update `.onboarding-card` to Tier 2 glass with generous radius and soft elevation shadow.
        *   Update `.btn`, `.btn-primary`, `.btn-secondary`, `.icon-btn`, inputs, and selects to translucent glass controls with focus rings (`0 0 0 3px var(--accent-blue-bg)`).
    5.  **Module Surfaces — Dashboard, Kanban, Inventory, Notes (lines 803–1886)**:
        *   Apply Tier 2 translucent surface fills (`var(--glass-surface-bg)`) and specular borders to top-level module cards, KPI tiles, Kanban columns, inventory table container, and notes workspace panes **without** `backdrop-filter` on repeating child items.
        *   Keep code blocks, inline code, and raw Markdown editor panes on high-contrast inset backgrounds (`var(--glass-inset-bg)`) for legibility.
        *   Apply Tier 3 glass (`var(--glass-overlay-bg)` + `var(--glass-blur-overlay)`) to the Notes floating slash menu, block context menu, and floating selection format bar.
    6.  **Modals & Toasts (lines 1887–1964)**:
        *   Update `.modal-backdrop` to a subtle dimmed blur (`rgba(...)` + `backdrop-filter: blur(6px)`).
        *   Update `.modal-dialog` and `.toast` to Tier 3 glass (`var(--glass-overlay-bg)` + `var(--glass-blur-overlay)`) with specular rim highlights and deep ambient shadows.
    7.  **Accessibility & Responsive Media Queries (lines 1965–2038)**:
        *   Add `@media (prefers-reduced-transparency: reduce)` overriding all glass fills to opaque colors and setting blur tokens to `none`.
        *   Add `@media (prefers-reduced-motion: reduce)` disabling non-essential transitions and hover transforms.

#### 2. `index.html` (Modify)

*   **Type / Scope**: Application shell markup and theme toggle label text (`c:\Users\ZX\Downloads\sysadmin-ops-desk\index.html`).
*   **Proposed Changes**:
    1.  Update `#theme-toggle-btn` default title/aria-label (lines 46–49) and `applyTheme` labels (lines 501–509) from `"Black"` / `"White"` to `"Dark"` / `"Light"` (matching the Dark Glass and Light Glass visual system) while keeping `localStorage` key `opsdesk_theme` and `data-theme="dark|light"` values unchanged for backward compatibility.

#### 3. `README.md` (Modify)

*   **Type / Scope**: Project documentation (`c:\Users\ZX\Downloads\sysadmin-ops-desk\README.md`).
*   **Proposed Changes**:
    1.  Add a brief note under Features documenting the Dark/Light Liquid Glass CSS3 UI and automatic `prefers-reduced-transparency` / `prefers-reduced-motion` accessibility fallbacks.

### Verification Plan

*   **Offline & Zero-Dependency Check**: Open `index.html` via `python -m http.server 8080` and via `file:///.../index.html` in Chrome/Edge with Network DevTools open; verify zero external requests and zero console errors.
*   **Contrast Audit**: Use Chrome DevTools CSS Overview and element contrast inspector across Dashboard, Tasks, Inventory, Notes, Modals, and Toasts in both Dark Glass and Light Glass modes; verify all body/monospace text meets `>= 4.5:1` and UI borders/icons meet `>= 3:1`.
*   **Compositor & Scroll Performance Check**: Populate 30+ inventory rows, 20+ Kanban cards, and a long Markdown note; record a 5-second scroll and drag-and-drop trace in Chrome DevTools Performance panel and inspect Layers panel to confirm `<= 6` active `backdrop-filter` layers and no dropped frames from blur recompositing.
*   **Accessibility Emulation**: Toggle `prefers-reduced-transparency: reduce` and `prefers-reduced-motion: reduce` in Chrome DevTools Rendering panel; verify all surfaces switch to opaque high-contrast fills with zero blur and transitions disabled.
*   **Persistence Regression Check**: Toggle Dark/Light theme, reload the page, and confirm `opsdesk_theme` in `localStorage` and `settings.theme` in `data.json` remain consistent.

--------------------------------------------------------------------------------

*Drafted with EGM*
