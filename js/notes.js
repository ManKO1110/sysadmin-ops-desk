(() => {
  'use strict';

  const MODULE_ID = 'notes';
  const AUTO_SAVE_DELAY_MS = 500;

  /**
   * Zero-dependency Markdown-to-HTML compiler with:
   * - XSS-safe escaping of raw text
   * - Fenced code blocks with language tags & copy button hooks
   * - GFM tables, task lists, blockquotes, inline formatting
   * - Portable asset image placeholders resolved via FileHandle + ObjectURL
   */
  function renderMarkdownToHtml(markdown, escapeHtml) {
    const raw = String(markdown || '').replace(/\r\n?/g, '\n');
    const codeBlocks = [];

    // Extract fenced code blocks first so inner syntax is untouched
    const withPlaceholders = raw.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      const cleanCode = code.replace(/\n$/, '');
      codeBlocks.push({ lang: lang || 'text', code: cleanCode });
      return `\n@@CODEBLOCK_${idx}@@\n`;
    });

    const formatInline = (text) => {
      const inlineCodes = [];
      let s = text.replace(/`([^`\n]+)`/g, (_, code) => {
        const idx = inlineCodes.length;
        inlineCodes.push(`<code class="inline-code">${escapeHtml(code)}</code>`);
        return `@@INLINECODE_${idx}@@`;
      });

      s = escapeHtml(s);

      // Images: ![alt](src)
      s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, alt, src) => {
        const decodedSrc = src.replace(/&amp;/g, '&');
        if (decodedSrc.startsWith('assets/') || decodedSrc.startsWith('./assets/')) {
          return `<img src="" data-asset-src="${escapeHtml(decodedSrc)}" alt="${alt}" loading="lazy">`;
        }
        if (/^https?:\/\//i.test(decodedSrc)) {
          return `<img src="${escapeHtml(decodedSrc)}" alt="${alt}" loading="lazy">`;
        }
        return `<span class="muted">[Blocked unsafe image path: ${escapeHtml(decodedSrc)}]</span>`;
      });

      // Links: [text](url)
      s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
        const decodedHref = href.replace(/&amp;/g, '&');
        if (/^(https?:\/\/|mailto:|ssh:\/\/)/i.test(decodedHref)) {
          return `<a href="${escapeHtml(decodedHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        }
        return label;
      });

      // Bold, Italic, Strikethrough
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
      s = s.replace(/(^|[^\w])\*([^*\n]+)\*/g, '$1<em>$2</em>');
      s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');

      s = s.replace(/@@INLINECODE_(\d+)@@/g, (_, idx) => inlineCodes[Number(idx)] || '');
      return s;
    };

    const lines = withPlaceholders.split('\n');
    const html = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Code block placeholder
      const cbMatch = line.trim().match(/^@@CODEBLOCK_(\d+)@@$/);
      if (cbMatch) {
        const block = codeBlocks[Number(cbMatch[1])];
        html.push(
          `<div class="code-block-wrapper" data-code-idx="${cbMatch[1]}">` +
          `<div class="code-block-header">` +
          `<span>${escapeHtml(block.lang)}</span>` +
          `<button type="button" class="btn btn-xs" data-copy-code="${cbMatch[1]}">Copy</button>` +
          `</div>` +
          `<pre><code>${escapeHtml(block.code)}</code></pre>` +
          `</div>`
        );
        i += 1;
        continue;
      }

      // Blank line
      if (!line.trim()) {
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
        html.push('<hr>');
        i += 1;
        continue;
      }

      // Heading (# to ######)
      const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        html.push(`<h${level}>${formatInline(hMatch[2])}</h${level}>`);
        i += 1;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        html.push(`<blockquote>${quoteLines.map(formatInline).join('<br>')}</blockquote>`);
        continue;
      }

      // Pipe Table (header + separator row)
      if (
        line.includes('|') &&
        i + 1 < lines.length &&
        /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
      ) {
        const splitRow = (row) =>
          row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        const headers = splitRow(line);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
          bodyRows.push(splitRow(lines[i]));
          i += 1;
        }
        html.push('<table><thead><tr>');
        for (const h of headers) html.push(`<th>${formatInline(h)}</th>`);
        html.push('</tr></thead><tbody>');
        for (const r of bodyRows) {
          html.push('<tr>');
          for (let c = 0; c < headers.length; c += 1) {
            html.push(`<td>${formatInline(r[c] || '')}</td>`);
          }
          html.push('</tr>');
        }
        html.push('</tbody></table>');
        continue;
      }

      // Unordered / Task List
      if (/^\s*[-*+]\s+/.test(line)) {
        html.push('<ul>');
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const itemText = lines[i].replace(/^\s*[-*+]\s+/, '');
          const taskMatch = itemText.match(/^\[([ xX])\]\s+(.*)$/);
          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === 'x' ? 'checked' : '';
            html.push(
              `<li style="list-style:none;margin-left:-16px">` +
              `<input type="checkbox" disabled ${checked} style="margin-right:6px;vertical-align:middle">` +
              `${formatInline(taskMatch[2])}</li>`
            );
          } else {
            html.push(`<li>${formatInline(itemText)}</li>`);
          }
          i += 1;
        }
        html.push('</ul>');
        continue;
      }

      // Ordered List
      if (/^\s*\d+\.\s+/.test(line)) {
        html.push('<ol>');
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const itemText = lines[i].replace(/^\s*\d+\.\s+/, '');
          html.push(`<li>${formatInline(itemText)}</li>`);
          i += 1;
        }
        html.push('</ol>');
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^@@CODEBLOCK_\d+@@$/.test(lines[i].trim()) &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^>\s?/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !/^(\*{3,}|-{3,}|_{3,})\s*$/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i]);
        i += 1;
      }
      html.push(`<p>${paraLines.map(formatInline).join('<br>')}</p>`);
    }

    return {
      html: html.join('\n'),
      codeBlocks
    };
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
      this._activeFilename = null;
      this._dirty = false;
      this._saveTimer = null;
      this._searchQuery = '';
    },

    async onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this.renderShell();
      await this.refreshNoteList();

      if (ctx.params && ctx.params.filename) {
        await this.openNote(ctx.params.filename);
      } else if (!this._activeFilename && this._notes.length > 0) {
        await this.openNote(this._notes[0].filename);
      } else if (this._activeFilename) {
        await this.renderPreview();
      }

      if (ctx.params && ctx.params.openNewModal) {
        this.promptNewNote();
      }
    },

    onDeactivate() {
      this.flushEditorSave();
      // Release ObjectURLs when leaving the Notes module to prevent memory leaks
      if (this._ctx && this._ctx.storage) {
        this._ctx.storage.revokeAssetUrls();
      }
    },

    renderShell() {
      const { kernel } = this._ctx;
      this._container.innerHTML = `
        <div class="view-header">
          <div>
            <h1 class="view-title">Markdown Runbooks &amp; Notes</h1>
            <p class="view-subtitle">Stored in <code>notes/*.md</code> &bull; Paste screenshots (<code>Ctrl+V</code>) directly to <code>assets/</code></p>
          </div>
          <div class="toolbar">
            <button id="notes-new-btn" class="btn btn-primary" type="button">+ New Note</button>
          </div>
        </div>

        <div class="notes-layout">
          <aside class="notes-sidebar">
            <div class="notes-sidebar-header">
              <input id="notes-search" class="input" type="search" placeholder="Filter notes..." value="${kernel.escapeHtml(this._searchQuery)}">
            </div>
            <div id="notes-file-list" class="notes-file-list"></div>
          </aside>

          <section class="notes-workspace">
            <div id="notes-empty" class="notes-empty-state">
              <div>Select a Markdown note from the left or create a new one.</div>
              <button id="notes-empty-new" class="btn btn-primary btn-sm" type="button">+ Create First Note</button>
            </div>

            <div id="notes-editor-wrap" class="hidden" style="display:flex;flex-direction:column;flex:1;min-height:0">
              <div class="notes-toolbar">
                <div class="notes-toolbar-left">
                  <span id="notes-active-title" class="mono" style="font-weight:600"></span>
                  <button id="notes-rename-btn" class="btn btn-xs" type="button">Rename</button>
                  <button id="notes-delete-btn" class="btn btn-xs btn-danger" type="button">Delete</button>
                </div>
                <div class="notes-toolbar-right">
                  <button class="btn btn-xs" type="button" data-md-insert="## ">H2</button>
                  <button class="btn btn-xs" type="button" data-md-insert="**bold**">Bold</button>
                  <button class="btn btn-xs" type="button" data-md-insert="- [ ] ">Checklist</button>
                  <button class="btn btn-xs" type="button" data-md-insert="\`\`\`bash\n\n\`\`\`\n">Code Block</button>
                  <button id="notes-save-btn" class="btn btn-primary btn-xs" type="button">Save (Ctrl+S)</button>
                </div>
              </div>

              <div class="notes-split">
                <div class="notes-editor-pane">
                  <textarea id="notes-textarea" class="notes-textarea" spellcheck="false" placeholder="Write Markdown here... Paste images with Ctrl+V to save into assets/"></textarea>
                  <div class="notes-editor-status">
                    <span id="notes-cursor-info">0 lines &bull; 0 chars</span>
                    <span id="notes-dirty-info">Synced</span>
                  </div>
                </div>
                <div class="notes-preview-pane">
                  <article id="notes-preview" class="md-preview"></article>
                </div>
              </div>
            </div>
          </section>
        </div>
      `;

      const searchEl = this._container.querySelector('#notes-search');
      const textarea = this._container.querySelector('#notes-textarea');

      searchEl.addEventListener('input', () => {
        this._searchQuery = searchEl.value;
        this.renderNoteListDom();
      });

      this._container.querySelector('#notes-new-btn').addEventListener('click', () => this.promptNewNote());
      this._container.querySelector('#notes-empty-new').addEventListener('click', () => this.promptNewNote());
      this._container.querySelector('#notes-rename-btn').addEventListener('click', () => this.promptRenameNote());
      this._container.querySelector('#notes-delete-btn').addEventListener('click', () => this.confirmDeleteNote());
      this._container.querySelector('#notes-save-btn').addEventListener('click', () => this.flushEditorSave());

      this._container.querySelectorAll('[data-md-insert]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.insertAtCursor(textarea, btn.dataset.mdInsert);
        });
      });

      textarea.addEventListener('input', () => {
        this._dirty = true;
        this.updateEditorStatus();
        this.renderPreview();
        this.scheduleAutoSave();
      });

      textarea.addEventListener('keydown', (e) => {
        // Tab inserts 2 spaces
        if (e.key === 'Tab') {
          e.preventDefault();
          this.insertAtCursor(textarea, '  ');
          return;
        }
        // Ctrl+S / Cmd+S saves immediately
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          this.flushEditorSave();
        }
      });

      // Intercept clipboard paste to capture binary images directly into assets/
      textarea.addEventListener('paste', async (e) => {
        const items = e.clipboardData && e.clipboardData.items;
        if (!items || !this._activeFilename) return;

        for (const item of items) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            e.preventDefault();
            const blob = item.getAsFile();
            if (!blob) return;
            try {
              const relPath = await this._ctx.storage.saveAsset(blob);
              // Insert strictly POSIX relative path (assets/img_YYYYMMDD_HHMMSS.png)
              this.insertAtCursor(textarea, `![image](${relPath})\n`);
              await this.flushEditorSave();
              this._ctx.kernel.toast(`Saved image to ${relPath}`, 'success');
            } catch (err) {
              this._ctx.kernel.toast(`Image paste failed: ${err.message}`, 'error', 4000);
            }
            break;
          }
        }
      });
    },

    insertAtCursor(textarea, snippet) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const value = textarea.value;
      textarea.value = value.slice(0, start) + snippet + value.slice(end);
      const nextPos = start + snippet.length;
      textarea.selectionStart = nextPos;
      textarea.selectionEnd = nextPos;
      textarea.focus();
      this._dirty = true;
      this.updateEditorStatus();
      this.renderPreview();
      this.scheduleAutoSave();
    },

    async refreshNoteList() {
      this._notes = await this._ctx.storage.listNotes();
      this.renderNoteListDom();
    },

    renderNoteListDom() {
      const { kernel } = this._ctx;
      const listEl = this._container.querySelector('#notes-file-list');
      if (!listEl) return;

      const q = this._searchQuery.trim().toLowerCase();
      const filtered = this._notes.filter((n) => !q || n.filename.toLowerCase().includes(q));

      if (filtered.length === 0) {
        listEl.innerHTML = `<div class="muted" style="font-size:12px;padding:12px;text-align:center">No notes</div>`;
        return;
      }

      listEl.innerHTML = '';
      for (const note of filtered) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `note-list-item ${note.filename === this._activeFilename ? 'active' : ''}`;
        item.innerHTML = `
          <div class="note-list-info">
            <div class="note-list-name">${kernel.escapeHtml(note.filename)}</div>
            <div class="note-list-date">${new Date(note.lastModified).toLocaleDateString()} &bull; ${(note.size / 1024).toFixed(1)} KB</div>
          </div>
        `;
        item.addEventListener('click', () => this.openNote(note.filename));
        listEl.appendChild(item);
      }
    },

    async openNote(filename) {
      const { storage, kernel } = this._ctx;
      if (this._dirty && this._activeFilename && this._activeFilename !== filename) {
        await this.flushEditorSave();
      }

      // Revoke old ObjectURLs from the previous note to prevent memory leaks
      if (this._activeFilename !== filename) {
        storage.revokeAssetUrls();
      }

      try {
        const content = await storage.readNote(filename);
        this._activeFilename = filename;
        this._dirty = false;

        this._container.querySelector('#notes-empty').classList.add('hidden');
        this._container.querySelector('#notes-editor-wrap').classList.remove('hidden');
        this._container.querySelector('#notes-active-title').textContent = filename;

        const textarea = this._container.querySelector('#notes-textarea');
        textarea.value = content;
        this.updateEditorStatus();
        this.renderNoteListDom();
        await this.renderPreview();
      } catch (err) {
        kernel.toast(`Could not open ${filename}: ${err.message}`, 'error');
      }
    },

    scheduleAutoSave() {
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
      const textarea = this._container?.querySelector('#notes-textarea');
      if (!textarea) return;

      await this._ctx.storage.writeNote(this._activeFilename, textarea.value);
      this._dirty = false;
      this.updateEditorStatus();
      await this.refreshNoteList();
    },

    updateEditorStatus() {
      const textarea = this._container?.querySelector('#notes-textarea');
      const cursorInfo = this._container?.querySelector('#notes-cursor-info');
      const dirtyInfo = this._container?.querySelector('#notes-dirty-info');
      if (!textarea || !cursorInfo || !dirtyInfo) return;

      const text = textarea.value;
      const lines = text ? text.split('\n').length : 0;
      cursorInfo.textContent = `${lines} line${lines === 1 ? '' : 's'} • ${text.length} chars`;
      dirtyInfo.textContent = this._dirty ? 'Unsaved changes...' : 'Saved to disk';
      dirtyInfo.style.color = this._dirty ? 'var(--accent-amber)' : 'var(--accent-green)';
    },

    async renderPreview() {
      const { kernel, storage } = this._ctx;
      const textarea = this._container?.querySelector('#notes-textarea');
      const previewEl = this._container?.querySelector('#notes-preview');
      if (!textarea || !previewEl) return;

      const { html, codeBlocks } = renderMarkdownToHtml(textarea.value, kernel.escapeHtml.bind(kernel));
      previewEl.innerHTML = html || '<p class="muted">Empty note.</p>';

      // Wire one-click copy buttons on fenced code blocks
      previewEl.querySelectorAll('[data-copy-code]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const idx = Number(btn.dataset.copyCode);
          const block = codeBlocks[idx];
          if (!block) return;
          const ok = await kernel.copyText(block.code, 'Code block copied');
          if (ok) {
            const orig = btn.textContent;
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.textContent = orig; }, 1400);
          }
        });
      });

      // Dynamically resolve POSIX relative assets/... images via FileHandle + ObjectURL
      const assetImgs = previewEl.querySelectorAll('img[data-asset-src]');
      await Promise.all(Array.from(assetImgs).map(async (img) => {
        const relPath = img.dataset.assetSrc;
        const objectUrl = await storage.resolveAssetUrl(relPath);
        if (objectUrl) {
          img.src = objectUrl;
        } else {
          img.alt = `Missing local asset: ${relPath}`;
          img.style.borderColor = 'var(--accent-red)';
          img.style.padding = '8px';
        }
      }));
    },

    promptNewNote() {
      const { kernel, storage } = this._ctx;
      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-field">
          <label for="note-new-name">Note Filename (.md)</label>
          <input id="note-new-name" class="input mono" type="text" required placeholder="e.g., k8s-incident-postmortem.md">
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="note-new-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Note</button>
        </div>
      `;
      form.querySelector('#note-new-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const raw = form.querySelector('#note-new-name').value.trim();
        if (!raw) return;
        try {
          const created = await storage.createNote(raw);
          kernel.closeModal();
          await this.refreshNoteList();
          await this.openNote(created);
          kernel.toast(`Created ${created}`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Create Markdown Note', form);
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
          this._activeFilename = finalName;
          kernel.closeModal();
          await this.refreshNoteList();
          await this.openNote(finalName);
          kernel.toast(`Renamed to ${finalName}`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Rename Note', form);
    },

    async confirmDeleteNote() {
      if (!this._activeFilename) return;
      const { kernel, storage } = this._ctx;
      const target = this._activeFilename;
      if (!confirm(`Permanently delete "${target}" from notes/?`)) return;

      try {
        this._dirty = false;
        if (this._saveTimer) {
          clearTimeout(this._saveTimer);
          this._saveTimer = null;
        }
        storage.revokeAssetUrls();
        await storage.deleteNote(target);
        this._activeFilename = null;
        await this.refreshNoteList();

        if (this._notes.length > 0) {
          await this.openNote(this._notes[0].filename);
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
