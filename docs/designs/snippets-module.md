# Code Snippets & Commands Module

*   **Author:** SysAdmin Ops
*   **Status:** Approved
*   **Date:** 2026-12-11

--------------------------------------------------------------------------------

## Overview

SysAdmin Ops Desk currently provides a Dashboard, Kanban Tasks board, IT Inventory table, and a Notion-style Markdown Notes & Runbooks module. While Notes handles long-form operational runbooks and postmortems, it is poorly suited for fast lookup of short, frequently reused shell commands, SQL queries, regexes, and configuration one-liners.

This document specifies a new pluggable **Snippets & Commands** module (`js/snippets.js`) backed by portable Markdown files with frontmatter stored inside a dedicated `snippets/` folder in the mounted workspace. Users can create, edit, tag, filter, search, and verbatim-copy snippets with one click while keeping 100% offline, zero-build, cross-OS portability.

## The Problem

1. **High friction for short command retrieval:** Finding a single `openssl`, `iptables`, `kubectl`, or `journalctl` one-liner currently requires opening individual runbook pages in `Notes & Runbooks` and scrolling to the relevant code block.
2. **No cross-cutting tag organization for commands:** Commands often span multiple systems or tools (for example, `#nginx`, `#tls`, `#linux`, `#docker`). Folder trees force a single hierarchy, whereas tags allow filtering across overlapping categories.
3. **Need for human-readable, portable files on disk:** Commands should remain inspectable and editable outside the browser in any text editor or Git diff without requiring a database or proprietary format.

**Proposed Solution:** Add a dedicated `Snippets` module registered with `AppKernel.registerModule(...)`. Each snippet is stored as an individual Markdown file with frontmatter (`snippets/<name>.md`) containing title, language/shell, tags, description, and code body. The UI provides instant keyword search, multi-tag / single-tag filtering, language filtering, and verbatim one-click clipboard copy.

## Goals

*   Store each snippet as a standalone, human-readable Markdown file with frontmatter inside `snippets/` in the mounted workspace folder.
*   Support full CRUD operations (create, edit, rename/slug update, delete) with debounced or explicit saving through `LocalStorageService`.
*   Provide a first-class **Tag** system: assign multiple tags to any snippet, display clickable tag chips on snippet cards/rows, list all available tags with usage counts for quick filtering, and match tags in the main search bar (with or without a leading `#`).
*   Support filtering by **search keyword** (matching title, description, tags, language, and code text), **tag**, and **language/shell** (e.g., `bash`, `powershell`, `sql`, `yaml`, `nginx`, `python`, `dockerfile`, `json`, `text`).
*   Provide **verbatim one-click Copy** on every snippet without altering or interpolating command syntax (safe for Docker `--format '{{.Names}}'`, Go templates, and Ansible).
*   Maintain strict zero-dependency, 100% offline, `file://` + `localhost` compatibility and full resilience against malformed or unreadable files in `snippets/`.

## Non-Goals

*   **No command execution from the browser:** The app will not run shell commands or open local terminals for snippets (SSH terminal launch remains in IT Inventory).
*   **No parameterized variable interpolation (`{{var}}`):** Copying is strictly verbatim to avoid colliding with Docker, Kubernetes, and Jinja2/Ansible syntax.
*   **No nested subfolder tree inside `snippets/`:** Organization relies on **Tags** and **Language** filters rather than nested folders (runbooks with folder trees remain in `Notes & Runbooks`).
*   **No third-party syntax highlighting libraries:** Code display uses native monospace styling and theme CSS variables to preserve the zero-dependency constraint.
*   **No external cloud sync or snippet sharing backend:** All persistence remains local inside the mounted workspace folder.

## Open Questions

*   None currently open; storage location (`snippets/`), file format (`snippets/<name>.md` with frontmatter), and copy behavior (verbatim one-click copy) are decided.

## Critical User Journeys (CUJs)

### CUJ 1: Save a New Tagged Command Snippet

*   **Given**: The user has a local workspace folder connected and navigates to the **Snippets** module.
*   **When**: The user clicks **+ New Snippet**, enters a title (e.g., `Check TLS Cert Expiry`), selects language `bash`, enters tags `tls, openssl, nginx`, adds a short description and the `openssl s_client ...` command, and saves.
*   **Then**: `LocalStorageService` writes `snippets/check-tls-cert-expiry.md` with valid frontmatter and fenced code block, emits `storage:saving` / `storage:saved`, and the new snippet appears immediately in the Snippets list with clickable `#tls`, `#openssl`, and `#nginx` tag chips.

### CUJ 2: Filter by Tag and Verbatim-Copy a Command

*   **Given**: The workspace contains 15+ snippets across `bash`, `powershell`, `sql`, and `yaml` with various tags.
*   **When**: The user clicks the `#tls` tag chip (or types `#tls` / `openssl` in the search box) and clicks **Copy** on the matching snippet.
*   **Then**: Only snippets matching `#tls` are displayed, the exact raw command text is copied verbatim to the clipboard (including any `{{...}}` or quotes), and the button briefly confirms `Copied!` alongside a toast notification.

### CUJ 3: Edit, Re-Tag, or Delete an Existing Snippet

*   **Given**: An existing snippet file `snippets/docker-ps-names.md` is loaded in the Snippets module.
*   **When**: The user edits the code or adds a new tag (`monitoring`) and saves, or deletes the snippet after confirmation.
*   **Then**: On edit, the `.md` file on disk is updated with the new frontmatter and code body and the tag filter bar updates its tag counts. On delete, the `.md` file is removed from `snippets/` and disappears from the UI without affecting other snippets or `data.json`.

### CUJ 4: Resilient Load of Hand-Edited or Unreadable Snippet Files

*   **Given**: A user manually edits a `.md` file in `snippets/` with missing/malformed frontmatter, or one file in `snippets/` is locked/unreadable, or a workspace from `v1.0.1` has no `snippets/` folder yet.
*   **When**: The user connects the workspace folder and opens the **Snippets** module.
*   **Then**: `snippets/` is automatically created if missing, malformed files fall back cleanly (deriving title from filename, empty tags, and raw body as code), unreadable files are skipped with a console warning, and the Snippets page loads with zero errors.

