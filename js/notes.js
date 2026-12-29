(() => {
  'use strict';

  const MODULE_ID = 'notes';
  const AUTO_SAVE_DELAY_MS = 1000;
  const STATUS_DEBOUNCE_MS = 600;
  const SIDEBAR_WIDTH_KEY = 'opsdesk_notes_sidebar_width';
  const COLLAPSED_FOLDERS_KEY = 'opsdesk_notes_collapsed_folders';
  const FULL_WIDTH_KEY = 'opsdesk_notes_full_width';
  const FTS_SLICE_SIZE = 20;

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / 1024).toFixed(1)} KB`;
  }

  function extractSnippet(text, query) {
    const src = String(text || '');
    const lower = src.toLowerCase();
    const idx = lower.indexOf(query);
    if (idx < 0) return '';
    const start = Math.max(0, idx - 32);
    const end = Math.min(src.length, idx + query.length + 48);
    const prefix = start > 0 ? '…' : '';
    const suffix = end < src.length ? '…' : '';
    return `${prefix}${src.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
  }

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Markdown Notes',
    order: 40,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._notes = [];
      this._folders = [];
      this._collapsedFolders = new Set();
      this._dragNotePath = null;
      this._activeFilename = null;
      this._editSessionId = 0;
      this._mode = 'rich'; // 'rich' | 'raw'
      this._dirty = false;
      this._pendingUploads = 0;
      this._saveTimer = null;
      this._statusTimer = null;
      this._searchQuery = '';
      this._editor = null;
      this._ftsToken = 0;
      this._lastSaveError = null;
      this._quickOpenOpen = false;

      this._onDocKeyDown = (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'p') {
          if (this._ctx.kernel.activeModuleId !== MODULE_ID) return;
          e.preventDefault();
          this.openQuickOpenModal();
        }
      };

      this._onBeforeUnload = (e) => {
        if (this._dirty || this._pendingUploads > 0) {
          e.preventDefault();
          e.returnValue = '';
        }
      };

      document.addEventListener('keydown', this._onDocKeyDown);
      window.addEventListener('beforeunload', this._onBeforeUnload);

      ctx.onCleanup(() => {
        document.removeEventListener('keydown', this._onDocKeyDown);
        window.removeEventListener('beforeunload', this._onBeforeUnload);
        this._cancelFtsIndexing();
        if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
        if (this._statusTimer) { clearTimeout(this._statusTimer); this._statusTimer = null; }
        if (this._editor) {
          this._editor.destroy();
          this._editor = null;
        }
        if (window.NotesMedia) {
          window.NotesMedia.terminateWorker();
        }
        this._pendingUploads = 0;
      });
    },

    async onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._loadPersistedCollapsedFolders();
      this.renderShell();
      await this.refreshNoteList();
      this._startFtsIndexing();

      if (ctx.params && ctx.params.filename) {
        await this.openNote(ctx.params.filename);
      } else if (!this._activeFilename && this._notes.length > 0) {
        await this.openNote(this._notes[0].path);
      } else if (this._activeFilename) {
        await this.openNote(this._activeFilename);
      }

      if (ctx.params && ctx.params.openNewModal) {
        this.promptNewNote();
      }
    },

    onDeactivate() {
      if (this._editor) this._editor.closePopovers();
      if (this._quickOpenOpen && this._ctx?.kernel) {
        this._ctx.kernel.closeModal();
        this._quickOpenOpen = false;
      }
      Promise.resolve(this.flushEditorSave()).catch((err) => {
        console.warn('[Notes] Save on deactivate failed:', err);
      });
      if (this._ctx && this._ctx.storage) {
        this._ctx.storage.revokeAssetUrls();
      }
    },

    // ------------------------------------------------------------------------
    // Persisted Sidebar Preferences (Width & Collapsed Folders)
    // ------------------------------------------------------------------------

    _getSavedSidebarWidth() {
      try {
        const v = parseInt(localStorage.getItem(SIDEBAR_WIDTH_KEY) || '', 10);
        if (Number.isFinite(v) && v >= 200 && v <= 440) return v;
      } catch (_) {}
      return 248;
    },

    _saveSidebarWidth(widthPx) {
      try {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(widthPx)));
      } catch (_) {}
    },

    _loadPersistedCollapsedFolders() {
      this._collapsedFolders = new Set();
      try {
        const wsId = this._ctx.storage.getWorkspaceId();
        const raw = JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS_KEY) || '{}');
        const list = Array.isArray(raw[wsId]) ? raw[wsId] : [];
        list.forEach((f) => this._collapsedFolders.add(String(f)));
      } catch (_) {}
    },

    _persistCollapsedFolders() {
      try {
        const wsId = this._ctx.storage.getWorkspaceId();
        const raw = JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS_KEY) || '{}');
        raw[wsId] = Array.from(this._collapsedFolders);
        localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify(raw));
      } catch (_) {}
    },

    // ------------------------------------------------------------------------
    // Shell DOM & Resizable Sidebar Wiring
    // ------------------------------------------------------------------------

    renderShell() {
      const { kernel, storage } = this._ctx;
      if (this._editor) {
        this._editor.destroy();
        this._editor = null;
      }

      const savedWidth = this._getSavedSidebarWidth();
      const isFullWidth = this._getSavedFullWidth();
      this._container.innerHTML = `
        <div class="notes-layout" id="notes-layout" style="--notes-sidebar-width: ${savedWidth}px">
          <aside class="notes-sidebar">
            <div class="notes-sidebar-header">
              <div class="notes-sidebar-search-row">
                <input id="notes-search" class="input" type="search" placeholder="Search titles &amp; content..." value="${kernel.escapeHtml(this._searchQuery)}">
                <button id="notes-quick-open-btn" class="btn btn-xs mono" type="button" title="Quick Open &amp; Full-Text Search (Ctrl+P)">Ctrl+P</button>
              </div>
              <div class="notes-sidebar-actions">
                <button id="notes-new-btn" class="btn btn-primary btn-xs" type="button" style="flex:1">+ Page</button>
                <button id="notes-new-folder-btn" class="btn btn-xs" type="button" style="flex:1">+ Folder</button>
              </div>
              <div class="notes-sidebar-tools">
                <button id="notes-collapse-all" class="btn btn-xs" type="button" title="Collapse all folders">Collapse</button>
                <button id="notes-reveal-active" class="btn btn-xs" type="button" title="Reveal active note in tree">Reveal</button>
                <button id="notes-refresh-tree" class="btn btn-xs" type="button" title="Force rescan notes/ from disk">Refresh</button>
                <button id="notes-clean-assets-btn" class="btn btn-xs" type="button" title="Scan and remove unused image files from assets/">Clean</button>
              </div>
            </div>
            <div id="notes-file-list" class="notes-file-list"></div>
          </aside>

          <div id="notes-sidebar-resizer" class="notes-sidebar-resizer" title="Drag to resize sidebar" role="separator" aria-orientation="vertical"></div>

          <section class="notes-workspace" id="notes-workspace">
            <div id="notes-empty" class="notes-empty-state">
              <div>Select a page from the sidebar or create a new runbook.</div>
              <button id="notes-empty-new" class="btn btn-primary btn-sm" type="button">+ Create First Page</button>
            </div>

            <div id="notes-editor-wrap" class="hidden" style="display:flex;flex-direction:column;flex:1;min-height:0">
              <div class="notes-toolbar">
                <div class="notes-toolbar-left">
                  <span class="muted" style="font-size:12px">notes /</span>
                  <span id="notes-active-title" class="mono" style="font-weight:600"></span>
                  <button id="notes-move-btn" class="btn btn-xs" type="button" title="Move page to another folder">Move</button>
                  <button id="notes-rename-btn" class="btn btn-xs" type="button">Rename</button>
                  <button id="notes-delete-btn" class="btn btn-xs btn-danger" type="button">Delete</button>
                </div>
                <div class="notes-toolbar-right">
                  <button id="notes-width-toggle-btn" class="btn btn-xs" type="button" title="Toggle Wide (1140px) vs Full Width editor">${isFullWidth ? 'Width: Full' : 'Width: Wide'}</button>
                  <button id="notes-export-html-btn" class="btn btn-xs" type="button" title="Export active note as standalone offline .html with embedded images">Export HTML</button>
                  <div class="segmented-toggle" role="tablist" aria-label="Editor mode">
                    <button id="mode-rich-btn" class="segmented-btn active" type="button">Rich</button>
                    <button id="mode-raw-btn" class="segmented-btn" type="button">Raw .md</button>
                  </div>
                  <button id="notes-save-btn" class="btn btn-primary btn-xs" type="button">Save (Ctrl+S)</button>
                </div>
              </div>

              <!-- Persistent Write-Error Recovery Banner -->
              <div id="notes-error-banner" class="notes-error-banner hidden" role="alert">
                <span id="notes-error-msg">Failed to save note to disk.</span>
                <div class="notes-error-actions">
                  <button id="notes-err-retry" class="btn btn-xs" type="button">Retry</button>
                  <button id="notes-err-reauth" class="btn btn-xs" type="button">Re-authorize</button>
                  <button id="notes-err-download" class="btn btn-xs btn-primary" type="button">Download .md</button>
                </div>
              </div>

              <!-- Sticky OneNote Formatting Ribbon -->
              <div id="notes-ribbon" class="notes-ribbon"></div>

              <!-- Rich OneNote Canvas -->
              <div id="notes-rich-scroll" class="notes-canvas-scroll">
                <div class="notion-page${isFullWidth ? ' is-full-width' : ''}" id="notion-page-sheet">
                  <div class="notion-page-header">
                    <input id="notion-page-title" class="notion-page-title" type="text" placeholder="Untitled Page">
                    <div class="notion-page-meta">
                      <span id="notion-meta-stats">0 blocks</span>
                      <span>Type <code>/</code> for blocks &bull; <code>Tab</code>/<code>Shift+Tab</code> indent list &bull; Drag/paste screenshots</span>
                    </div>
                  </div>
                  <div id="note-editor-root" class="note-editor-root" contenteditable="true" spellcheck="true" aria-label="Rich note editor"></div>
                </div>
              </div>

              <!-- Raw Markdown Fallback View -->
              <div id="notes-raw-wrap" class="notes-raw-wrap hidden">
                <textarea id="notes-raw-textarea" class="notes-textarea" spellcheck="false" placeholder="Raw Markdown source..."></textarea>
              </div>

              <div class="notes-editor-status">
                <span id="notes-cursor-info">0 blocks &bull; 0 words</span>
                <span id="notes-dirty-info">Saved to disk</span>
              </div>
            </div>
          </section>
        </div>
      `;

      // Wire top & sidebar buttons
      const searchEl = this._container.querySelector('#notes-search');
      searchEl.addEventListener('input', () => {
        this._searchQuery = searchEl.value;
        this.renderNoteListDom();
      });

      this._container.querySelector('#notes-quick-open-btn').addEventListener('click', () => this.openQuickOpenModal());
      this._container.querySelector('#notes-clean-assets-btn').addEventListener('click', () => this.openCleanUnusedAssetsModal());
      this._container.querySelector('#notes-new-btn').addEventListener('click', () => this.promptNewNote());
      this._container.querySelector('#notes-new-folder-btn').addEventListener('click', () => this.promptNewFolder());
      this._container.querySelector('#notes-empty-new').addEventListener('click', () => this.promptNewNote());
      this._container.querySelector('#notes-move-btn').addEventListener('click', () => this.promptMoveNote());
      this._container.querySelector('#notes-rename-btn').addEventListener('click', () => this.promptRenameNote());
      this._container.querySelector('#notes-delete-btn').addEventListener('click', () => this.confirmDeleteNote());
      this._container.querySelector('#notes-width-toggle-btn').addEventListener('click', () => this.togglePageWidth());
      this._container.querySelector('#notes-export-html-btn').addEventListener('click', () => this.exportActiveNoteToHtml());
      this._container.querySelector('#notes-save-btn').addEventListener('click', () => this.flushEditorSave());

      this._container.querySelector('#notes-collapse-all').addEventListener('click', () => {
        this._folders.forEach((f) => this._collapsedFolders.add(f));
        this._persistCollapsedFolders();
        this.renderNoteListDom();
      });
      this._container.querySelector('#notes-reveal-active').addEventListener('click', () => {
        if (!this._activeFilename) return;
        this._expandAncestors(this._activeFilename);
        this.renderNoteListDom();
        const activeBtn = this._container.querySelector(`.note-list-item[data-note-path="${CSS.escape(this._activeFilename)}"]`);
        if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest' });
      });
      this._container.querySelector('#notes-refresh-tree').addEventListener('click', async () => {
        await this.refreshNoteList({ force: true });
        this._startFtsIndexing();
        kernel.toast('Notes folder rescanned from disk', 'info');
      });

      this._container.querySelector('#mode-rich-btn').addEventListener('click', () => this.setMode('rich'));
      this._container.querySelector('#mode-raw-btn').addEventListener('click', () => this.setMode('raw'));

      // Error recovery banner actions
      this._container.querySelector('#notes-err-retry').addEventListener('click', () => this.flushEditorSave());
      this._container.querySelector('#notes-err-reauth').addEventListener('click', async () => {
        try {
          const granted = await storage.requestWritePermission();
          if (granted) {
            kernel.toast('Write permission restored', 'success');
            await this.flushEditorSave();
          } else {
            kernel.toast('Write permission was not granted', 'warning');
          }
        } catch (err) {
          kernel.toast(`Re-authorize failed: ${err.message}`, 'error');
        }
      });
      this._container.querySelector('#notes-err-download').addEventListener('click', () => this._downloadActiveMarkdown());

      // Resizable sidebar drag splitter
      const layoutEl = this._container.querySelector('#notes-layout');
      const resizerEl = this._container.querySelector('#notes-sidebar-resizer');
      resizerEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        resizerEl.setPointerCapture(e.pointerId);
        const startX = e.clientX;
        const startW = this._getSavedSidebarWidth();
        const onMove = (ev) => {
          const next = Math.max(200, Math.min(440, startW + (ev.clientX - startX)));
          layoutEl.style.setProperty('--notes-sidebar-width', `${next}px`);
          this._saveSidebarWidth(next);
        };
        const onUp = (ev) => {
          try { resizerEl.releasePointerCapture(ev.pointerId); } catch (_) {}
          resizerEl.removeEventListener('pointermove', onMove);
          resizerEl.removeEventListener('pointerup', onUp);
          resizerEl.removeEventListener('pointercancel', onUp);
        };
        resizerEl.addEventListener('pointermove', onMove);
        resizerEl.addEventListener('pointerup', onUp);
        resizerEl.addEventListener('pointercancel', onUp);
      });

      // Title input wiring
      const titleInput = this._container.querySelector('#notion-page-title');
      const editorRoot = this._container.querySelector('#note-editor-root');
      titleInput.addEventListener('input', () => this.markDirty());
      titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault();
          editorRoot.focus();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          this.flushEditorSave();
        }
      });

      // Raw mode wiring
      const rawTextarea = this._container.querySelector('#notes-raw-textarea');
      rawTextarea.addEventListener('input', () => this.markDirty());
      rawTextarea.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = rawTextarea.selectionStart;
          const end = rawTextarea.selectionEnd;
          rawTextarea.value = `${rawTextarea.value.slice(0, s)}  ${rawTextarea.value.slice(end)}`;
          rawTextarea.selectionStart = s + 2;
          rawTextarea.selectionEnd = s + 2;
          this.markDirty();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          this.flushEditorSave();
        }
      });

      // Initialize OneNote rich-text editor controller
      this._editor = window.NotesEditor.create({
        ribbonEl: this._container.querySelector('#notes-ribbon'),
        editorRoot,
        titleInput,
        scrollEl: this._container.querySelector('#notes-rich-scroll'),
        storage,
        kernel,
        getActiveContext: () => ({
          filename: this._activeFilename,
          editSessionId: this._editSessionId
        }),
        onDirty: () => this.markDirty(),
        onPendingDelta: (delta) => {
          this._pendingUploads = Math.max(0, this._pendingUploads + delta);
          this._updateDirtyIndicator();
        },
        onRequestSave: () => this.flushEditorSave()
      });
    },

    // ------------------------------------------------------------------------
    // Mode Switch (Rich <-> Raw .md) & Note Open
    // ------------------------------------------------------------------------

    async setMode(nextMode) {
      if (this._mode === nextMode) return;
      const richScroll = this._container.querySelector('#notes-rich-scroll');
      const ribbonEl = this._container.querySelector('#notes-ribbon');
      const rawWrap = this._container.querySelector('#notes-raw-wrap');
      const rawTextarea = this._container.querySelector('#notes-raw-textarea');
      const btnRich = this._container.querySelector('#mode-rich-btn');
      const btnRaw = this._container.querySelector('#mode-raw-btn');

      if (this._editor) this._editor.closePopovers();

      if (nextMode === 'raw') {
        rawTextarea.value = this._editor ? this._editor.getMarkdown() : '';
        this._mode = 'raw';
        richScroll.classList.add('hidden');
        ribbonEl.classList.add('hidden');
        rawWrap.classList.remove('hidden');
        btnRich.classList.remove('active');
        btnRaw.classList.add('active');
        rawTextarea.focus();
      } else {
        const parsed = window.NotesCodec.parseMarkdownToCanonicalHtml(rawTextarea.value);
        this._mode = 'rich';
        rawWrap.classList.add('hidden');
        richScroll.classList.remove('hidden');
        ribbonEl.classList.remove('hidden');
        btnRaw.classList.remove('active');
        btnRich.classList.add('active');
        if (this._editor) {
          this._editor.loadDocument(parsed.pageTitle, parsed.html);
        }
      }
      this._updateStatsNow();
    },

    async openNote(filename) {
      const { storage, kernel } = this._ctx;
      if (this._dirty && this._activeFilename && this._activeFilename !== filename) {
        try {
          await this.flushEditorSave();
        } catch (_) {
          // Keep error banner visible if outgoing save failed
        }
      }

      if (this._activeFilename !== filename) {
        storage.revokeAssetUrls();
      }

      try {
        const content = await storage.readNote(filename);
        this._activeFilename = filename;
        this._editSessionId += 1;
        this._dirty = false;
        this._hideErrorBanner();
        this._expandAncestors(filename);

        this._container.querySelector('#notes-empty').classList.add('hidden');
        this._container.querySelector('#notes-editor-wrap').classList.remove('hidden');
        this._container.querySelector('#notes-active-title').textContent = filename;

        if (this._mode === 'raw') {
          this._container.querySelector('#notes-raw-textarea').value = content;
        } else if (this._editor) {
          const parsed = window.NotesCodec.parseMarkdownToCanonicalHtml(content);
          this._editor.loadDocument(parsed.pageTitle, parsed.html);
          this._editor.syncFormatToggle();
        }

        this._updateStatsNow();
        this._updateDirtyIndicator();
        this.renderNoteListDom();
      } catch (err) {
        kernel.toast(`Could not open ${filename}: ${err.message}`, 'error');
      }
    },

    _expandAncestors(notePath) {
      if (!notePath || !notePath.includes('/')) return;
      const parts = notePath.split('/').slice(0, -1);
      let acc = '';
      let changed = false;
      for (const seg of parts) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (this._collapsedFolders.delete(acc)) changed = true;
      }
      if (changed) this._persistCollapsedFolders();
    },

    // ------------------------------------------------------------------------
    // Cached Sidebar Tree, Folder Counts & Incremental Row Patch (<10 ms)
    // ------------------------------------------------------------------------

    async refreshNoteList(options = {}) {
      const tree = await this._ctx.storage.listNotesTree(options);
      this._folders = tree.folders;
      this._notes = tree.notes;
      this.renderNoteListDom();
    },

    _patchSidebarRowInPlace(path, size, lastModified) {
      const idx = this._notes.findIndex((n) => n.path === path);
      if (idx >= 0) {
        this._notes[idx].size = size;
        this._notes[idx].lastModified = lastModified;
      }
      const listEl = this._container?.querySelector('#notes-file-list');
      if (!listEl) return;
      const row = listEl.querySelector(`.note-list-item[data-note-path="${CSS.escape(path)}"] .note-list-date`);
      if (row) {
        row.textContent = `${new Date(lastModified).toLocaleDateString()} • ${formatBytes(size)}`;
      }
    },

    _buildTreeStructure(folders, notes) {
      const root = { name: '', path: '', folders: new Map(), notes: [], totalCount: 0 };
      const ensureFolderNode = (folderPath) => {
        if (!folderPath) return root;
        let curr = root;
        let acc = '';
        for (const seg of folderPath.split('/')) {
          acc = acc ? `${acc}/${seg}` : seg;
          if (!curr.folders.has(seg)) {
            curr.folders.set(seg, { name: seg, path: acc, folders: new Map(), notes: [], totalCount: 0 });
          }
          curr = curr.folders.get(seg);
        }
        return curr;
      };
      for (const f of folders) ensureFolderNode(f);
      for (const n of notes) {
        const node = ensureFolderNode(n.folder || '');
        node.notes.push(n);
      }
      const countRecursive = (node) => {
        let total = node.notes.length;
        for (const sub of node.folders.values()) total += countRecursive(sub);
        node.totalCount = total;
        return total;
      };
      countRecursive(root);
      return root;
    },

    renderNoteListDom() {
      const { kernel, storage } = this._ctx;
      const listEl = this._container?.querySelector('#notes-file-list');
      if (!listEl) return;

      const prevScroll = listEl.scrollTop;
      const q = this._searchQuery.trim().toLowerCase();
      listEl.innerHTML = '';

      const rootDrop = document.createElement('div');
      rootDrop.className = 'tree-root-row';
      rootDrop.innerHTML = `<span class="mono">notes/</span><span class="muted" style="font-size:10.5px">${this._notes.length} pages</span>`;
      rootDrop.addEventListener('dragover', (e) => {
        if (!this._dragNotePath) return;
        e.preventDefault();
        rootDrop.classList.add('tree-drop-target');
      });
      rootDrop.addEventListener('dragleave', () => rootDrop.classList.remove('tree-drop-target'));
      rootDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        rootDrop.classList.remove('tree-drop-target');
        const notePath = e.dataTransfer.getData('text/plain') || this._dragNotePath;
        if (notePath) this.handleMoveNoteToFolder(notePath, '');
      });
      listEl.appendChild(rootDrop);

      if (q) {
        const wsId = storage.getWorkspaceId();
        const matches = this._queryNotesAndFts(wsId, q);
        if (matches.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'muted';
          empty.style.cssText = 'font-size:12px;padding:12px;text-align:center';
          empty.textContent = 'No matching pages';
          listEl.appendChild(empty);
          return;
        }
        for (const m of matches) {
          listEl.appendChild(this._buildNoteTreeItem(m.note, 0, true, m.snippet));
        }
        return;
      }

      if (this._folders.length === 0 && this._notes.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.style.cssText = 'font-size:12px;padding:12px;text-align:center';
        empty.textContent = 'No pages or folders yet';
        listEl.appendChild(empty);
        return;
      }

      const rootNode = this._buildTreeStructure(this._folders, this._notes);
      this._renderTreeNode(rootNode, listEl, 0);
      listEl.scrollTop = prevScroll;
    },

    _renderTreeNode(node, container, depth) {
      const { kernel, storage } = this._ctx;
      const subFolders = Array.from(node.folders.values()).sort((a, b) => a.name.localeCompare(b.name));

      for (const folder of subFolders) {
        const isCollapsed = this._collapsedFolders.has(folder.path);
        const folderRow = document.createElement('div');
        folderRow.className = 'tree-folder-row';
        folderRow.style.paddingLeft = `${8 + depth * 14}px`;
        folderRow.innerHTML = `
          <span class="tree-chevron">${isCollapsed ? '▸' : '▾'}</span>
          <span class="tree-folder-icon" aria-hidden="true">📁</span>
          <span class="tree-folder-name">${kernel.escapeHtml(folder.name)}</span>
          <span class="tree-folder-count">${folder.totalCount}</span>
          <span class="tree-folder-actions">
            <button type="button" class="tree-mini-btn" data-folder-add-note title="New page in ${kernel.escapeHtml(folder.path)}">+</button>
            <button type="button" class="tree-mini-btn" data-folder-delete title="Delete folder ${kernel.escapeHtml(folder.path)}">&times;</button>
          </span>
        `;

        folderRow.addEventListener('click', (e) => {
          if (e.target.closest('.tree-mini-btn')) return;
          if (this._collapsedFolders.has(folder.path)) {
            this._collapsedFolders.delete(folder.path);
          } else {
            this._collapsedFolders.add(folder.path);
          }
          this._persistCollapsedFolders();
          this.renderNoteListDom();
        });

        folderRow.querySelector('[data-folder-add-note]').addEventListener('click', (e) => {
          e.stopPropagation();
          this.promptNewNote(folder.path);
        });

        folderRow.querySelector('[data-folder-delete]').addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!confirm(`Delete folder "${folder.path}" and all notes inside it?`)) return;
          try {
            if (this._activeFilename && (this._activeFilename === folder.path || this._activeFilename.startsWith(`${folder.path}/`))) {
              this._dirty = false;
              this._activeFilename = null;
              storage.revokeAssetUrls();
            }
            await storage.deleteFolder(folder.path);
            await window.NotesMedia.CacheDb.deleteFtsFolder(storage.getWorkspaceId(), folder.path);
            await this.refreshNoteList();
            if (!this._activeFilename) {
              if (this._notes.length > 0) {
                await this.openNote(this._notes[0].path);
              } else {
                this._container.querySelector('#notes-editor-wrap').classList.add('hidden');
                this._container.querySelector('#notes-empty').classList.remove('hidden');
              }
            }
            kernel.toast(`Deleted folder "${folder.path}"`, 'info');
          } catch (err) {
            kernel.toast(`Delete folder failed: ${err.message}`, 'error');
          }
        });

        folderRow.addEventListener('dragover', (e) => {
          if (!this._dragNotePath) return;
          e.preventDefault();
          folderRow.classList.add('tree-drop-target');
        });
        folderRow.addEventListener('dragleave', () => folderRow.classList.remove('tree-drop-target'));
        folderRow.addEventListener('drop', (e) => {
          e.preventDefault();
          folderRow.classList.remove('tree-drop-target');
          const notePath = e.dataTransfer.getData('text/plain') || this._dragNotePath;
          if (notePath) this.handleMoveNoteToFolder(notePath, folder.path);
        });

        container.appendChild(folderRow);
        if (!isCollapsed) {
          this._renderTreeNode(folder, container, depth + 1);
        }
      }

      const sortedNotes = [...node.notes].sort((a, b) => a.name.localeCompare(b.name));
      for (const note of sortedNotes) {
        container.appendChild(this._buildNoteTreeItem(note, depth, false, ''));
      }
    },

    _buildNoteTreeItem(note, depth, showFullPath, snippet = '') {
      const { kernel } = this._ctx;
      const item = document.createElement('button');
      item.type = 'button';
      item.draggable = true;
      item.dataset.notePath = note.path;
      item.className = `note-list-item ${note.path === this._activeFilename ? 'active' : ''}`;
      item.style.paddingLeft = `${10 + depth * 14}px`;
      item.title = `${note.path} (drag onto any folder to move)`;
      const rawLabel = showFullPath ? note.path : note.name;
      const displayLabel = rawLabel.replace(/\.md$/i, '');
      item.innerHTML = `
        <span class="tree-file-icon" aria-hidden="true">📄</span>
        <div class="note-list-info">
          <div class="note-list-name">${kernel.escapeHtml(displayLabel)}</div>
          ${snippet ? `<div class="note-list-snippet">${kernel.escapeHtml(snippet)}</div>` : ''}
          <div class="note-list-date">${new Date(note.lastModified).toLocaleDateString()} &bull; ${formatBytes(note.size)}</div>
        </div>
      `;
      item.addEventListener('click', () => this.openNote(note.path));
      item.addEventListener('dragstart', (e) => {
        this._dragNotePath = note.path;
        e.dataTransfer.setData('text/plain', note.path);
        e.dataTransfer.effectAllowed = 'move';
        item.classList.add('is-dragging');
      });
      item.addEventListener('dragend', () => {
        this._dragNotePath = null;
        item.classList.remove('is-dragging');
        this._container?.querySelectorAll('.tree-drop-target').forEach((el) => el.classList.remove('tree-drop-target'));
      });
      return item;
    },

    async handleMoveNoteToFolder(notePath, targetFolder) {
      const { storage, kernel } = this._ctx;
      try {
        if (this._activeFilename === notePath && this._dirty) {
          await this.flushEditorSave();
        }
        const nextPath = await storage.moveNote(notePath, targetFolder);
        if (nextPath === notePath) return;
        const wsId = storage.getWorkspaceId();
        const prevEntry = window.NotesMedia.CacheDb.getFtsEntry(wsId, notePath);
        await window.NotesMedia.CacheDb.deleteFtsEntry(wsId, notePath);
        if (prevEntry) {
          await window.NotesMedia.CacheDb.upsertFtsEntry(wsId, { ...prevEntry, path: nextPath });
        }
        if (this._activeFilename === notePath) {
          this._activeFilename = nextPath;
          const titleEl = this._container?.querySelector('#notes-active-title');
          if (titleEl) titleEl.textContent = nextPath;
        }
        if (targetFolder) this._expandAncestors(nextPath);
        await this.refreshNoteList();
        kernel.toast(`Moved to ${targetFolder ? `${targetFolder}/` : 'notes/'}`, 'success');
      } catch (err) {
        kernel.toast(`Move failed: ${err.message}`, 'error');
      }
    },

    // ------------------------------------------------------------------------
    // Idle-Chunked IndexedDB + In-Memory Full-Text Search & Ctrl+P Quick Open
    // ------------------------------------------------------------------------

    _cancelFtsIndexing() {
      this._ftsToken += 1;
    },

    async _startFtsIndexing() {
      const myToken = ++this._ftsToken;
      const { storage } = this._ctx;
      if (!storage.isConnected()) return;
      const wsId = storage.getWorkspaceId();
      const CacheDb = window.NotesMedia.CacheDb;

      await CacheDb.hydrateFtsWorkspace(wsId);
      if (this._ftsToken !== myToken) return;

      // Prune stale FTS entries for notes no longer in workspace
      const liveSet = new Set(this._notes.map((n) => n.path));
      for (const entry of CacheDb.listFtsForWorkspace(wsId)) {
        if (!liveSet.has(entry.path)) {
          await CacheDb.deleteFtsEntry(wsId, entry.path);
        }
      }

      const toIndex = this._notes.filter((n) => {
        const cached = CacheDb.getFtsEntry(wsId, n.path);
        return !cached || cached.size !== n.size || cached.lastModified !== n.lastModified;
      });

      const yieldIdle = () => new Promise((resolve) => {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(() => resolve(), { timeout: 250 });
        } else {
          setTimeout(resolve, 16);
        }
      });

      for (let i = 0; i < toIndex.length; i += FTS_SLICE_SIZE) {
        if (this._ftsToken !== myToken) return;
        const slice = toIndex.slice(i, i + FTS_SLICE_SIZE);
        for (const note of slice) {
          if (this._ftsToken !== myToken) return;
          try {
            const text = await storage.readNote(note.path);
            await this._indexNoteContent(wsId, note.path, text, note.size, note.lastModified);
          } catch (_) {}
        }
        await yieldIdle();
      }
    },

    async _indexNoteContent(wsId, path, rawMd, size, lastModified) {
      const titleMatch = String(rawMd || '').match(/^#\s+(.+)$/m);
      const title = titleMatch ? titleMatch[1].trim() : path.replace(/\.md$/i, '');
      const plain = String(rawMd || '').replace(/```[\s\S]*?```/g, (m) => m.replace(/```[a-z0-9_-]*/gi, '')).replace(/<[^>]+>/g, ' ');
      await window.NotesMedia.CacheDb.upsertFtsEntry(wsId, {
        path,
        title,
        size,
        lastModified,
        bodyLower: plain.toLowerCase(),
        previewText: plain
      });
    },

    _queryNotesAndFts(wsId, q) {
      const CacheDb = window.NotesMedia.CacheDb;
      const results = [];
      const seen = new Set();

      // 1. Immediate filename / path matches
      for (const note of this._notes) {
        if (note.path.toLowerCase().includes(q)) {
          const entry = CacheDb.getFtsEntry(wsId, note.path);
          const snippet = entry ? extractSnippet(entry.previewText, q) : '';
          results.push({ note, snippet, score: 2 });
          seen.add(note.path);
        }
      }

      // 2. Full-text body matches from in-memory / IndexedDB FTS index
      for (const note of this._notes) {
        if (seen.has(note.path)) continue;
        const entry = CacheDb.getFtsEntry(wsId, note.path);
        if (entry && entry.bodyLower && entry.bodyLower.includes(q)) {
          results.push({ note, snippet: extractSnippet(entry.previewText, q), score: 1 });
          seen.add(note.path);
        }
      }
      return results;
    },

    openQuickOpenModal() {
      const { kernel, storage } = this._ctx;
      const wsId = storage.getWorkspaceId();
      const wrap = document.createElement('div');
      wrap.className = 'notes-quick-open-modal';
      wrap.innerHTML = `
        <input id="notes-qo-input" class="input" type="search" placeholder="Jump to page by filename or content keyword... (↑↓ Enter Esc)" autocomplete="off">
        <div id="notes-qo-list" class="notes-qo-list"></div>
      `;

      const input = wrap.querySelector('#notes-qo-input');
      const list = wrap.querySelector('#notes-qo-list');
      let items = [];
      let activeIdx = 0;

      const renderResults = () => {
        const q = input.value.trim().toLowerCase();
        items = q
          ? this._queryNotesAndFts(wsId, q).slice(0, 40)
          : this._notes.slice(0, 25).map((note) => ({ note, snippet: '' }));
        activeIdx = Math.min(activeIdx, Math.max(0, items.length - 1));

        if (items.length === 0) {
          list.innerHTML = `<div class="muted" style="padding:16px;text-align:center">No matching notes found</div>`;
          return;
        }

        list.innerHTML = '';
        items.forEach((entry, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `notes-qo-item ${idx === activeIdx ? 'active' : ''}`;
          btn.innerHTML = `
            <div class="notes-qo-title">${kernel.escapeHtml(entry.note.path.replace(/\.md$/i, ''))}</div>
            ${entry.snippet ? `<div class="notes-qo-snippet">${kernel.escapeHtml(entry.snippet)}</div>` : ''}
          `;
          btn.addEventListener('click', () => {
            this._quickOpenOpen = false;
            kernel.closeModal();
            this.openNote(entry.note.path);
          });
          list.appendChild(btn);
        });
      };

      input.addEventListener('input', () => { activeIdx = 0; renderResults(); });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (items.length) activeIdx = (activeIdx + 1) % items.length;
          renderResults();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (items.length) activeIdx = (activeIdx - 1 + items.length) % items.length;
          renderResults();
        } else if (e.key === 'Enter' && items[activeIdx]) {
          e.preventDefault();
          this._quickOpenOpen = false;
          kernel.closeModal();
          this.openNote(items[activeIdx].note.path);
        }
      });

      renderResults();
      this._quickOpenOpen = true;
      kernel.openModal('Quick Open & Full-Text Search (Ctrl+P)', wrap, { size: 'lg', closeOnBackdrop: false });
      setTimeout(() => input.focus(), 30);
    },

    // ------------------------------------------------------------------------
    // Fail-Closed Clean Unused Assets Maintenance Modal
    // ------------------------------------------------------------------------

    async scanUnusedAssets() {
      const { storage } = this._ctx;
      if (this._pendingUploads > 0) {
        throw new Error('Wait for in-progress screenshot uploads to finish before cleaning unused assets.');
      }
      await storage.drainWriteQueues();
      if (this._dirty && this._activeFilename) {
        await this.flushEditorSave();
      }

      const { notes } = await storage.listNotesTree({ force: true });
      const referenced = new Set();
      const assetRe = /(?:\.?\/)?assets\/[a-zA-Z0-9._\/-]+/g;

      // Fail closed: if ANY .md file fails to read, abort so referenced assets are never mistakenly deleted
      for (const note of notes) {
        let content;
        try {
          content = await storage.readNote(note.path);
        } catch (readErr) {
          throw new Error(`Aborted cleanup (fail-closed): could not read "${note.path}": ${readErr.message}`);
        }
        const matches = String(content || '').match(assetRe) || [];
        for (const raw of matches) {
          const norm = window.NotesSchema.normalizeAssetPath(raw);
          if (norm) referenced.add(norm);
        }
      }

      const allAssets = await storage.listAssetsRecursive();
      const orphans = allAssets.filter((a) => !referenced.has(a.path));
      const totalBytes = orphans.reduce((sum, a) => sum + (a.size || 0), 0);
      return { totalAssets: allAssets.length, referencedCount: referenced.size, orphans, totalBytes };
    },

    async openCleanUnusedAssetsModal() {
      const { kernel, storage } = this._ctx;
      const body = document.createElement('div');
      body.innerHTML = `<div class="muted" style="padding:12px 0">Scanning all notes and <code>assets/</code> files...</div>`;
      kernel.openModal('Clean Unused Assets', body, { size: 'lg', closeOnBackdrop: false });

      try {
        const report = await this.scanUnusedAssets();
        if (report.orphans.length === 0) {
          body.innerHTML = `
            <div style="padding:12px 0">
              <strong>No unused assets found.</strong>
              <p class="muted" style="margin-top:6px">Scanned ${report.totalAssets} files in <code>assets/</code>; all are referenced by notes.</p>
            </div>
            <div class="form-actions"><button type="button" class="btn btn-primary" id="clean-close-btn">Done</button></div>
          `;
          body.querySelector('#clean-close-btn').addEventListener('click', () => kernel.closeModal());
          return;
        }

        body.innerHTML = `
          <div style="margin-bottom:10px">
            Found <strong>${report.orphans.length}</strong> unreferenced file${report.orphans.length === 1 ? '' : 's'}
            (reclaimable: <strong>${formatBytes(report.totalBytes)}</strong>) out of ${report.totalAssets} total asset files.
          </div>
          <div class="notes-cleanup-warn">
            Note: Confirming deletion permanently removes these files from <code>assets/</code> and clears the current page's Undo stack.
          </div>
          <div class="notes-cleanup-list mono">
            ${report.orphans.map((a) => `<div class="notes-cleanup-row"><span>${kernel.escapeHtml(a.path)}</span><span class="muted">${formatBytes(a.size)}</span></div>`).join('')}
          </div>
          <div class="form-actions" style="margin-top:14px">
            <button type="button" class="btn btn-secondary" id="clean-cancel-btn">Cancel</button>
            <button type="button" class="btn btn-danger" id="clean-confirm-btn">Delete ${report.orphans.length} Unused File${report.orphans.length === 1 ? '' : 's'}</button>
          </div>
        `;

        body.querySelector('#clean-cancel-btn').addEventListener('click', () => kernel.closeModal());
        body.querySelector('#clean-confirm-btn').addEventListener('click', async () => {
          const btn = body.querySelector('#clean-confirm-btn');
          btn.disabled = true;
          btn.textContent = 'Deleting...';
          const wsId = storage.getWorkspaceId();
          let deleted = 0;
          for (const orphan of report.orphans) {
            try {
              await storage.deleteAsset(orphan.path);
              await window.NotesMedia.CacheDb.deleteAssetHashByPath(wsId, orphan.path);
              deleted += 1;
            } catch (delErr) {
              console.warn('[Notes] Could not delete asset:', orphan.path, delErr);
            }
          }
          if (this._editor) this._editor.clearUndoHistory();
          kernel.closeModal();
          kernel.toast(`Deleted ${deleted} unused asset file${deleted === 1 ? '' : 's'} (${formatBytes(report.totalBytes)})`, 'success');
        });
      } catch (err) {
        body.innerHTML = `
          <div class="notes-cleanup-warn">${kernel.escapeHtml(err.message)}</div>
          <div class="form-actions" style="margin-top:12px"><button type="button" class="btn btn-secondary" id="clean-err-close">Close</button></div>
        `;
        body.querySelector('#clean-err-close').addEventListener('click', () => kernel.closeModal());
      }
    },

    // ------------------------------------------------------------------------
    // Debounced Status, Auto-Save & Persistent Failure Recovery
    // ------------------------------------------------------------------------

    markDirty() {
      this._dirty = true;
      this._updateDirtyIndicator();
      this._scheduleStatusUpdate();
      this._scheduleAutoSave();
    },

    _scheduleStatusUpdate() {
      if (this._statusTimer) clearTimeout(this._statusTimer);
      this._statusTimer = setTimeout(() => {
        this._statusTimer = null;
        this._updateStatsNow();
      }, STATUS_DEBOUNCE_MS);
    },

    _updateStatsNow() {
      const cursorInfo = this._container?.querySelector('#notes-cursor-info');
      const metaStats = this._container?.querySelector('#notion-meta-stats');
      if (!cursorInfo) return;

      let blocks = 0;
      let words = 0;
      if (this._mode === 'raw') {
        const md = this._container?.querySelector('#notes-raw-textarea')?.value || '';
        words = md.trim() ? md.trim().split(/\s+/).length : 0;
        blocks = md.trim() ? md.split(/\n{2,}/).length : 0;
      } else if (this._editor) {
        const s = this._editor.getStats();
        blocks = s.blocks;
        words = s.words;
      }

      const summary = `${blocks} block${blocks === 1 ? '' : 's'} • ${words} word${words === 1 ? '' : 's'}`;
      cursorInfo.textContent = summary;
      if (metaStats) metaStats.textContent = summary;
    },

    _updateDirtyIndicator() {
      const dirtyInfo = this._container?.querySelector('#notes-dirty-info');
      if (!dirtyInfo) return;
      if (this._pendingUploads > 0) {
        dirtyInfo.textContent = `Saving ${this._pendingUploads} screenshot${this._pendingUploads === 1 ? '' : 's'}...`;
        dirtyInfo.style.color = 'var(--accent-blue)';
      } else if (this._lastSaveError) {
        dirtyInfo.textContent = 'Save failed — see banner above';
        dirtyInfo.style.color = 'var(--accent-red)';
      } else if (this._dirty) {
        dirtyInfo.textContent = 'Unsaved changes...';
        dirtyInfo.style.color = 'var(--accent-amber)';
      } else {
        dirtyInfo.textContent = 'Saved to disk';
        dirtyInfo.style.color = 'var(--accent-green)';
      }
    },

    _showErrorBanner(err) {
      this._lastSaveError = err;
      const banner = this._container?.querySelector('#notes-error-banner');
      const msg = this._container?.querySelector('#notes-error-msg');
      if (msg) msg.textContent = `Failed to save "${this._activeFilename || 'note'}": ${err && err.message ? err.message : 'Write error'}`;
      if (banner) banner.classList.remove('hidden');
      this._updateDirtyIndicator();
    },

    _hideErrorBanner() {
      this._lastSaveError = null;
      const banner = this._container?.querySelector('#notes-error-banner');
      if (banner) banner.classList.add('hidden');
    },

    _getCurrentMarkdownText() {
      if (this._mode === 'raw') {
        return this._container?.querySelector('#notes-raw-textarea')?.value ?? '';
      }
      return this._editor ? this._editor.getMarkdown() : '';
    },

    _downloadActiveMarkdown() {
      const md = this._getCurrentMarkdownText();
      const name = (this._activeFilename || 'unsaved-note.md').split('/').pop();
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    },

    _getSavedFullWidth() {
      try {
        return localStorage.getItem(FULL_WIDTH_KEY) === '1';
      } catch (_) {
        return false;
      }
    },

    togglePageWidth() {
      const next = !this._getSavedFullWidth();
      try {
        localStorage.setItem(FULL_WIDTH_KEY, next ? '1' : '0');
      } catch (_) {}
      const sheet = this._container?.querySelector('#notion-page-sheet');
      const btn = this._container?.querySelector('#notes-width-toggle-btn');
      if (sheet) sheet.classList.toggle('is-full-width', next);
      if (btn) btn.textContent = next ? 'Width: Full' : 'Width: Wide';
    },

    _blobToDataUrl(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('Failed to encode asset blob'));
        reader.readAsDataURL(blob);
      });
    },

    /**
     * Pure async builder for a self-contained offline HTML document from a note's Markdown.
     * Resolves assets/... images to embedded Base64 data URIs ONLY inside the exported HTML.
     */
    async buildStandaloneHtml(pageTitle, mdText, { resolveAssetDataUrl = null, theme = 'light', filename = '' } = {}) {
      const Codec = window.NotesCodec;
      const Schema = window.NotesSchema;
      const Highlighter = window.SyntaxHighlighter;
      const esc = Schema ? Schema.escapeHtml : ((s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
      const unesc = Schema ? Schema.unescapeHtml : ((s) => String(s ?? ''));

      const parsed = Codec.parseMarkdownToCanonicalHtml(mdText || '');
      const title = String(pageTitle || parsed.pageTitle || filename.replace(/\.md$/i, '') || 'Untitled Note').trim();
      let bodyHtml = parsed.html || '<p><br></p>';

      // 1. Expand code islands into syntax-highlighted <pre> blocks
      bodyHtml = bodyHtml.replace(
        /<div\b[^>]*class="[^"]*note-code-island[^"]*"[^>]*><\/div>/gi,
        (fullTag) => {
          const langM = fullTag.match(/\bdata-lang="([^"]*)"/i);
          const codeM = fullTag.match(/\bdata-code="([^"]*)"/i);
          const lang = langM ? unesc(langM[1]) : 'text';
          const code = codeM ? unesc(codeM[1]) : '';
          const rendered = Highlighter ? Highlighter.highlight(code, lang) : esc(code);
          return `<div class="exp-code-wrap"><div class="exp-code-lang">${esc(lang)}</div><pre class="syntax-code"><code>${rendered}</code></pre></div>`;
        }
      );

      // 2. Expand table islands into clean semantic HTML tables preserving column & overall widths
      bodyHtml = bodyHtml.replace(
        /<div\b[^>]*class="[^"]*note-table-island[^"]*"[^>]*><\/div>/gi,
        (fullTag) => {
          const tblM = fullTag.match(/\bdata-table-json="([^"]*)"/i);
          const colsM = fullTag.match(/\bdata-col-widths="([^"]*)"/i);
          const twM = fullTag.match(/\bdata-table-width="(\d+)"/i);
          let rows = [['Col 1', 'Col 2']];
          if (tblM) {
            try { rows = JSON.parse(unesc(tblM[1])); } catch (_) {}
          }
          const colWidths = colsM
            ? colsM[1].split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => Number.isFinite(n) && n >= 40)
            : null;
          const tableWidth = twM ? parseInt(twM[1], 10) : null;
          const cols = Math.max(1, rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 1));
          const colgroupHtml = colWidths && colWidths.length > 0
            ? `<colgroup>${Array.from({ length: cols }, (_, i) => `<col${colWidths[i] ? ` style="width:${colWidths[i]}px"` : ''}>`).join('')}</colgroup>`
            : '';
          const styleAttr = tableWidth && tableWidth >= 200
            ? ` style="width:${tableWidth}px;table-layout:fixed"`
            : (colWidths && colWidths.length > 0 ? ' style="table-layout:fixed"' : '');
          const headCells = Array.from({ length: cols }, (_, i) => `<th>${esc((rows[0] && rows[0][i]) ?? '')}</th>`).join('');
          const bodyRows = rows.slice(1).map((r) =>
            `<tr>${Array.from({ length: cols }, (_, i) => `<td>${esc((r && r[i]) ?? '')}</td>`).join('')}</tr>`
          ).join('');
          return `<div class="exp-table-wrap"><table class="exp-table"${styleAttr}>${colgroupHtml}<thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
        }
      );

      // 3. Inline workspace images (assets/...) as Base64 data URIs
      const assetMatches = [];
      bodyHtml.replace(/<img\b([^>]*)\bdata-asset-src="([^"]+)"([^>]*)>/gi, (full, pre, relPath, post) => {
        assetMatches.push({ full, pre, relPath: unesc(relPath), post });
        return full;
      });

      const resolvedMap = new Map();
      for (const item of assetMatches) {
        if (resolvedMap.has(item.relPath)) continue;
        let dataUri = '';
        if (typeof resolveAssetDataUrl === 'function') {
          try {
            dataUri = await resolveAssetDataUrl(item.relPath) || '';
          } catch (_) {
            dataUri = '';
          }
        }
        resolvedMap.set(item.relPath, dataUri);
      }

      bodyHtml = bodyHtml.replace(/<img\b([^>]*)\bdata-asset-src="([^"]+)"([^>]*)>/gi, (_, pre, rawPath, post) => {
        const relPath = unesc(rawPath);
        const dataUri = resolvedMap.get(relPath) || '';
        const mergedAttrs = `${pre} ${post}`.replace(/\bdraggable="[^"]*"/gi, '').replace(/\bdecoding="[^"]*"/gi, '').trim();
        if (!dataUri) {
          return `<div class="exp-img-missing">[Missing image: ${esc(relPath)}]</div>`;
        }
        return `<img src="${dataUri}" ${mergedAttrs}>`;
      });

      // 4. Clean contenteditable attributes & add semantic checklist markers
      bodyHtml = bodyHtml.replace(/\scontenteditable="[^"]*"/gi, '');
      bodyHtml = bodyHtml.replace(/<li\s+data-checked="true">/gi, '<li class="chk-done" data-checked="true"><span class="chk-box">&#9745;</span> ');
      bodyHtml = bodyHtml.replace(/<li\s+data-checked="false">/gi, '<li class="chk-todo" data-checked="false"><span class="chk-box">&#9744;</span> ');

      const isDark = theme === 'dark';
      const exportDate = new Date().toLocaleString();
      const maxWidthCss = this._getSavedFullWidth() ? '100%' : '1140px';

      return `<!DOCTYPE html>
<html lang="en" data-theme="${isDark ? 'dark' : 'light'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <style>
    :root {
      --bg: ${isDark ? '#141917' : '#f7f7f4'};
      --sheet: ${isDark ? '#1a201e' : '#ffffff'};
      --surface: ${isDark ? '#212926' : '#f5f5f1'};
      --border: ${isDark ? '#2d3733' : '#e4e4dd'};
      --text: ${isDark ? '#ecf1ef' : '#181b19'};
      --muted: ${isDark ? '#9aa6a1' : '#5e6661'};
      --accent: ${isDark ? '#38b2a6' : '#155e57'};
      --stripe: ${isDark ? 'rgba(255,255,255,0.03)' : 'rgba(21,94,87,0.035)'};
      --fg-red: ${isDark ? '#f87171' : '#b8292f'};
      --fg-amber: ${isDark ? '#fbbf24' : '#b45309'};
      --fg-green: ${isDark ? '#4ade80' : '#166534'};
      --fg-blue: ${isDark ? '#60a5fa' : '#1d4ed8'};
      --fg-purple: ${isDark ? '#c084fc' : '#6d28d9'};
      --fg-muted: ${isDark ? '#94a3b8' : '#64706a'};
      --bg-yellow: ${isDark ? 'rgba(250,204,21,0.24)' : '#fef08a'};
      --bg-green: ${isDark ? 'rgba(74,222,128,0.22)' : '#d1fae5'};
      --bg-blue: ${isDark ? 'rgba(96,165,250,0.24)' : '#dbeafe'};
      --bg-pink: ${isDark ? 'rgba(244,114,182,0.24)' : '#fce7f3'};
      --bg-amber: ${isDark ? 'rgba(251,191,36,0.24)' : '#ffedd5'};
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px 48px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", Helvetica, Arial, sans-serif;
      font-size: 15px;
      line-height: 1.65;
    }
    .page {
      max-width: ${maxWidthCss};
      margin: 0 auto;
      background: var(--sheet);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 32px 40px;
    }
    .doc-header {
      border-bottom: 1px solid var(--border);
      padding-bottom: 14px;
      margin-bottom: 22px;
    }
    .doc-title { margin: 0; font-size: 28px; font-weight: 700; letter-spacing: -0.02em; }
    .doc-meta { margin-top: 6px; font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    h1, h2, h3 { margin: 1.2em 0 0.45em; line-height: 1.3; }
    h1 { font-size: 24px; } h2 { font-size: 20px; } h3 { font-size: 17px; }
    p { margin: 0.5em 0; }
    p.note-spacer { min-height: 1em; }
    a { color: var(--accent); text-decoration: underline; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; background: var(--surface); padding: 1px 5px; border-radius: 4px; }
    blockquote { margin: 0.8em 0; padding: 10px 14px; border-left: 3px solid var(--accent); background: var(--surface); border-radius: 0 8px 8px 0; }
    hr { border: none; border-top: 1px solid var(--border); margin: 18px 0; }
    ul, ol { margin: 0.45em 0; padding-left: 1.65em; }
    ul ul, ul ol, ol ul, ol ol { margin: 0.2em 0; }
    ul.note-checklist { list-style: none; padding-left: 0.4em; }
    ul.note-checklist ul.note-checklist { padding-left: 1.4em; }
    li.chk-done { color: var(--muted); text-decoration: line-through; }
    .chk-box { display: inline-block; margin-right: 4px; text-decoration: none; color: var(--accent); }
    span[data-fg="red"] { color: var(--fg-red); }
    span[data-fg="amber"] { color: var(--fg-amber); }
    span[data-fg="green"] { color: var(--fg-green); }
    span[data-fg="blue"] { color: var(--fg-blue); }
    span[data-fg="purple"] { color: var(--fg-purple); }
    span[data-fg="muted"] { color: var(--fg-muted); }
    mark[data-bg="yellow"] { background: var(--bg-yellow); color: inherit; padding: 0 3px; border-radius: 3px; }
    mark[data-bg="green"] { background: var(--bg-green); color: inherit; padding: 0 3px; border-radius: 3px; }
    mark[data-bg="blue"] { background: var(--bg-blue); color: inherit; padding: 0 3px; border-radius: 3px; }
    mark[data-bg="pink"] { background: var(--bg-pink); color: inherit; padding: 0 3px; border-radius: 3px; }
    mark[data-bg="amber"] { background: var(--bg-amber); color: inherit; padding: 0 3px; border-radius: 3px; }
    figure { margin: 14px 0; display: flex; flex-direction: column; }
    figure[data-align="left"] { align-items: flex-start; }
    figure[data-align="center"] { align-items: center; }
    figure[data-align="right"] { align-items: flex-end; }
    figure img { max-width: 100%; height: auto; border-radius: 8px; border: 1px solid var(--border); }
    figcaption { font-size: 12px; color: var(--muted); margin-top: 6px; }
    .exp-img-missing { padding: 10px 14px; border: 1px dashed var(--border); border-radius: 8px; font-size: 12px; color: var(--muted); }
    .exp-code-wrap { margin: 12px 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; background: var(--surface); }
    .exp-code-lang { font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--muted); padding: 5px 12px; border-bottom: 1px solid var(--border); }
    pre.syntax-code { margin: 0; padding: 12px 14px; overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.5; }
    pre.syntax-code code { background: transparent; padding: 0; font-size: inherit; }
    .tok-keyword { color: ${isDark ? '#7dd3fc' : '#0f5e7a'}; font-weight: 600; }
    .tok-string { color: ${isDark ? '#86efac' : '#166534'}; }
    .tok-comment { color: var(--muted); font-style: italic; }
    .tok-number { color: ${isDark ? '#fdba74' : '#b45309'}; }
    .tok-var, .tok-key { color: ${isDark ? '#c4b5fd' : '#6d28d9'}; }
    .tok-flag { color: ${isDark ? '#fca5a5' : '#9f1239'}; }
    .exp-table-wrap { margin: 12px 0; overflow-x: auto; }
    .exp-table { width: 100%; border-collapse: collapse; border: 1px solid var(--border); font-size: 13.5px; }
    .exp-table th, .exp-table td { border: 1px solid var(--border); padding: 8px 11px; text-align: left; vertical-align: top; word-break: break-word; }
    .exp-table thead th { background: var(--surface); font-weight: 600; }
    .exp-table tbody tr:nth-child(even) { background: var(--stripe); }
    @media print { body { background: #fff; padding: 0; } .page { border: none; max-width: 100%; padding: 0; } }
  </style>
</head>
<body>
  <article class="page">
    <header class="doc-header">
      <h1 class="doc-title">${esc(title)}</h1>
      <div class="doc-meta">Exported from SysAdmin Ops Desk${filename ? ` &bull; ${esc(filename)}` : ''} &bull; ${esc(exportDate)}</div>
    </header>
    <main>${bodyHtml}</main>
  </article>
</body>
</html>`;
    },

    async exportActiveNoteToHtml() {
      const { kernel, storage } = this._ctx;
      if (!this._activeFilename) {
        kernel.toast('Open a note first before exporting to HTML', 'warning');
        return;
      }
      try {
        const md = this._getCurrentMarkdownText();
        const titleInput = this._container?.querySelector('#notion-page-title');
        const pageTitle = titleInput ? titleInput.value.trim() : '';
        const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';

        const htmlDoc = await this.buildStandaloneHtml(pageTitle, md, {
          filename: this._activeFilename,
          theme,
          resolveAssetDataUrl: async (relPath) => {
            const blob = await storage.readAssetBlob(relPath);
            return this._blobToDataUrl(blob);
          }
        });

        const baseName = (this._activeFilename.split('/').pop() || 'note').replace(/\.md$/i, '');
        const blob = new Blob([htmlDoc], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${baseName}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        kernel.toast(`Exported ${baseName}.html`, 'success');
      } catch (err) {
        kernel.toast(`HTML export failed: ${err.message}`, 'error');
      }
    },

    _scheduleAutoSave() {
      if (this._saveTimer) clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => {
        this._saveTimer = null;
        this.flushEditorSave();
      }, AUTO_SAVE_DELAY_MS);
    },

    async flushEditorSave() {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      if (!this._activeFilename || !this._dirty) return;

      const targetPath = this._activeFilename;
      const markdown = this._getCurrentMarkdownText();

      try {
        await this._ctx.storage.writeNote(targetPath, markdown);
        if (this._activeFilename === targetPath) {
          this._dirty = false;
          this._hideErrorBanner();
          this._updateDirtyIndicator();
        }
        const tree = await this._ctx.storage.listNotesTree();
        const updatedMeta = tree.notes.find((n) => n.path === targetPath);
        const size = updatedMeta ? updatedMeta.size : markdown.length;
        const lastModified = updatedMeta ? updatedMeta.lastModified : Date.now();
        this._patchSidebarRowInPlace(targetPath, size, lastModified);
        await this._indexNoteContent(this._ctx.storage.getWorkspaceId(), targetPath, markdown, size, lastModified);
      } catch (err) {
        // Preserve _dirty === true and show persistent recovery banner
        this._dirty = true;
        this._showErrorBanner(err);
      }
    },

    // ------------------------------------------------------------------------
    // Note & Folder CRUD Modals
    // ------------------------------------------------------------------------

    promptNewNote(defaultFolder = '') {
      const { kernel, storage } = this._ctx;
      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field full">
            <label for="note-new-folder">Folder</label>
            <select id="note-new-folder" class="select mono">
              <option value="">notes/ (Root)</option>
              ${this._folders.map((f) => `<option value="${kernel.escapeHtml(f)}" ${f === defaultFolder ? 'selected' : ''}>notes/${kernel.escapeHtml(f)}/</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label for="note-new-name">Page Filename (.md)</label>
            <input id="note-new-name" class="input mono" type="text" required placeholder="e.g., k8s-incident-postmortem.md">
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="note-new-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Page</button>
        </div>
      `;
      form.querySelector('#note-new-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const folder = form.querySelector('#note-new-folder').value;
        const raw = form.querySelector('#note-new-name').value.trim();
        if (!raw) return;
        const fullPath = folder ? `${folder}/${raw}` : raw;
        try {
          const created = await storage.createNote(fullPath);
          kernel.closeModal();
          await this.refreshNoteList();
          await this.openNote(created);
          kernel.toast(`Created ${created}`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Create Markdown Page', form);
    },

    promptNewFolder(defaultParent = '') {
      const { kernel, storage } = this._ctx;
      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field full">
            <label for="folder-parent">Parent Folder</label>
            <select id="folder-parent" class="select mono">
              <option value="">notes/ (Root)</option>
              ${this._folders.map((f) => `<option value="${kernel.escapeHtml(f)}" ${f === defaultParent ? 'selected' : ''}>notes/${kernel.escapeHtml(f)}/</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label for="folder-new-name">Folder Name *</label>
            <input id="folder-new-name" class="input mono" type="text" required placeholder="e.g., linux, networking, k8s/prod">
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="folder-new-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Folder</button>
        </div>
      `;
      form.querySelector('#folder-new-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const parent = form.querySelector('#folder-parent').value;
        const name = form.querySelector('#folder-new-name').value.trim();
        if (!name) return;
        const fullPath = parent ? `${parent}/${name}` : name;
        try {
          const created = await storage.createFolder(fullPath);
          kernel.closeModal();
          await this.refreshNoteList();
          kernel.toast(`Created folder notes/${created}/`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Create Notes Folder', form);
    },

    promptMoveNote(targetPath = null) {
      const notePath = targetPath || this._activeFilename;
      if (!notePath) return;
      const { kernel } = this._ctx;
      const currentFolder = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : '';

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-field">
          <label for="note-move-folder">Move <code class="mono">${kernel.escapeHtml(notePath)}</code> to:</label>
          <select id="note-move-folder" class="select mono">
            <option value="" ${currentFolder === '' ? 'selected' : ''}>notes/ (Root)</option>
            ${this._folders.map((f) => `<option value="${kernel.escapeHtml(f)}" ${f === currentFolder ? 'selected' : ''}>notes/${kernel.escapeHtml(f)}/</option>`).join('')}
          </select>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="note-move-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Move Page</button>
        </div>
      `;
      form.querySelector('#note-move-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const destFolder = form.querySelector('#note-move-folder').value;
        kernel.closeModal();
        await this.handleMoveNoteToFolder(notePath, destFolder);
      });
      kernel.openModal('Move Page to Folder', form);
    },

    promptRenameNote() {
      if (!this._activeFilename) return;
      const { kernel, storage } = this._ctx;
      const current = this._activeFilename;

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-field">
          <label for="note-rename-input">New Filename (.md)</label>
          <input id="note-rename-input" class="input mono" type="text" required value="${kernel.escapeHtml(current)}">
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="note-ren-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Rename</button>
        </div>
      `;
      form.querySelector('#note-ren-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const nextName = form.querySelector('#note-rename-input').value.trim();
        if (!nextName) return;
        try {
          await this.flushEditorSave();
          const finalName = await storage.renameNote(current, nextName);
          const wsId = storage.getWorkspaceId();
          const prevEntry = window.NotesMedia.CacheDb.getFtsEntry(wsId, current);
          await window.NotesMedia.CacheDb.deleteFtsEntry(wsId, current);
          if (prevEntry) {
            await window.NotesMedia.CacheDb.upsertFtsEntry(wsId, { ...prevEntry, path: finalName });
          }
          this._activeFilename = finalName;
          kernel.closeModal();
          await this.refreshNoteList();
          await this.openNote(finalName);
          kernel.toast(`Renamed to ${finalName}`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Rename Page', form);
    },

    async confirmDeleteNote() {
      if (!this._activeFilename) return;
      const { kernel, storage } = this._ctx;
      const target = this._activeFilename;
      if (!confirm(`Permanently delete "${target}" from notes/?`)) return;

      try {
        this._dirty = false;
        if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
        storage.revokeAssetUrls();
        await storage.deleteNote(target);
        await window.NotesMedia.CacheDb.deleteFtsEntry(storage.getWorkspaceId(), target);
        this._activeFilename = null;
        await this.refreshNoteList();

        if (this._notes.length > 0) {
          await this.openNote(this._notes[0].path);
        } else {
          this._container.querySelector('#notes-editor-wrap').classList.add('hidden');
          this._container.querySelector('#notes-empty').classList.remove('hidden');
        }
        kernel.toast(`Deleted ${target}`, 'info');
      } catch (err) {
        kernel.toast(`Delete failed: ${err.message}`, 'error');
      }
    }
  });
})();
