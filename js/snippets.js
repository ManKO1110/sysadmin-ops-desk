(() => {
  'use strict';

  const MODULE_ID = 'snippets';
  const LANGUAGES = [
    'bash',
    'powershell',
    'sql',
    'yaml',
    'nginx',
    'python',
    'dockerfile',
    'json',
    'javascript',
    'text'
  ];

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Snippets & Cmds',
    order: 50,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._snippets = [];
      this._filters = { search: '', language: 'ALL', tag: 'ALL' };

      ctx.onCleanup(ctx.bus.on('snippets:updated', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.reload();
        }
      }));
    },

    async onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this.renderShell();
      await this.reload();
      if (ctx.params && ctx.params.openNewModal) {
        this.openSnippetModal();
      }
    },

    async reload() {
      this._snippets = await this._ctx.storage.listSnippets();
      this.refreshLanguageOptions();
      this.renderTagBar();
      this.renderGrid();
    },

    renderShell() {
      const { kernel } = this._ctx;
      this._container.innerHTML = `
        <div class="view-header">
          <div>
            <h1 class="view-title">Snippets &amp; Commands</h1>
            <p class="view-subtitle">Stored in <code>snippets/*.md</code> with frontmatter &bull; Filter by tag or language &bull; Verbatim one-click copy</p>
          </div>
          <div class="toolbar">
            <input id="snp-search" class="input" style="width:240px" type="search" placeholder="Search title, code, #tag..." value="${kernel.escapeHtml(this._filters.search)}">
            <select id="snp-lang-filter" class="select" style="width:145px">
              <option value="ALL">All Languages</option>
              ${LANGUAGES.map((l) => `<option value="${l}" ${this._filters.language === l ? 'selected' : ''}>${l}</option>`).join('')}
            </select>
            <button id="snp-add-btn" class="btn btn-primary" type="button">+ New Snippet</button>
          </div>
        </div>

        <div id="snp-tag-bar" class="snippet-tag-bar"></div>
        <div id="snp-grid" class="snippets-grid"></div>
      `;

      const searchEl = this._container.querySelector('#snp-search');
      const langEl = this._container.querySelector('#snp-lang-filter');

      searchEl.addEventListener('input', () => {
        this._filters.search = searchEl.value;
        this.renderGrid();
      });
      langEl.addEventListener('change', () => {
        this._filters.language = langEl.value;
        this.renderGrid();
      });
      this._container.querySelector('#snp-add-btn').addEventListener('click', () => this.openSnippetModal());
    },

    refreshLanguageOptions() {
      const langEl = this._container?.querySelector('#snp-lang-filter');
      if (!langEl) return;
      const { kernel } = this._ctx;
      const langSet = new Set(LANGUAGES);
      for (const s of this._snippets) {
        if (s.language) langSet.add(s.language);
      }
      const allLangs = Array.from(langSet);
      langEl.innerHTML = `<option value="ALL">All Languages</option>` +
        allLangs.map((l) => `<option value="${kernel.escapeHtml(l)}" ${this._filters.language === l ? 'selected' : ''}>${kernel.escapeHtml(l)}</option>`).join('');
    },

    getAllTagCounts() {
      const counts = new Map();
      for (const s of this._snippets) {
        for (const t of (s.tags || [])) {
          const key = t.toLowerCase();
          if (!counts.has(key)) counts.set(key, { label: t, count: 0 });
          counts.get(key).count += 1;
        }
      }
      return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    },

    renderTagBar() {
      const bar = this._container?.querySelector('#snp-tag-bar');
      if (!bar) return;
      const { kernel } = this._ctx;
      const tags = this.getAllTagCounts();

      // Reset active tag filter if that tag no longer exists
      if (this._filters.tag !== 'ALL' && !tags.some((t) => t.label.toLowerCase() === this._filters.tag.toLowerCase())) {
        this._filters.tag = 'ALL';
      }

      bar.innerHTML = '';

      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = `tag tag-chip ${this._filters.tag === 'ALL' ? 'tag-chip-active' : ''}`;
      allBtn.textContent = `All (${this._snippets.length})`;
      allBtn.addEventListener('click', () => {
        this._filters.tag = 'ALL';
        this.renderTagBar();
        this.renderGrid();
      });
      bar.appendChild(allBtn);

      for (const item of tags) {
        const isActive = this._filters.tag.toLowerCase() === item.label.toLowerCase();
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `tag tag-chip ${isActive ? 'tag-chip-active' : ''}`;
        btn.innerHTML = `#${kernel.escapeHtml(item.label)} <span class="muted">(${item.count})</span>`;
        btn.addEventListener('click', () => {
          this._filters.tag = isActive ? 'ALL' : item.label;
          this.renderTagBar();
          this.renderGrid();
        });
        bar.appendChild(btn);
      }
    },

    getFilteredSnippets() {
      const q = this._filters.search.trim().toLowerCase().replace(/^#/, '');
      const lang = this._filters.language;
      const activeTag = this._filters.tag.toLowerCase();

      return this._snippets.filter((s) => {
        if (lang !== 'ALL' && s.language !== lang) return false;
        if (activeTag !== 'all') {
          const hasTag = (s.tags || []).some((t) => t.toLowerCase() === activeTag);
          if (!hasTag) return false;
        }
        if (q) {
          const hay = `${s.title} ${s.description} ${s.language} ${(s.tags || []).join(' ')} ${s.code} ${s.filename}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    },

    renderGrid() {
      const grid = this._container?.querySelector('#snp-grid');
      if (!grid) return;
      const { kernel, storage } = this._ctx;
      const items = this.getFilteredSnippets();

      if (items.length === 0) {
        grid.innerHTML = `
          <div class="card snippets-empty">
            <div style="font-weight:600;margin-bottom:6px">No matching snippets found</div>
            <div class="muted" style="font-size:13px;margin-bottom:14px">
              Save reusable shell commands, SQL queries, or config snippets as portable Markdown files in <code>snippets/</code>.
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="snp-empty-add">+ New Snippet</button>
          </div>
        `;
        grid.querySelector('#snp-empty-add')?.addEventListener('click', () => this.openSnippetModal());
        return;
      }

      grid.innerHTML = '';

      for (const snp of items) {
        const card = document.createElement('article');
        card.className = 'card snippet-card';

        const tags = Array.isArray(snp.tags) ? snp.tags : [];
        const tagsHtml = tags.length
          ? tags.map((t) => `<button type="button" class="tag tag-chip" data-snp-tag="${kernel.escapeHtml(t)}">#${kernel.escapeHtml(t)}</button>`).join('')
          : '<span class="muted" style="font-size:11.5px">No tags</span>';

        const highlightedCardCode = window.SyntaxHighlighter
          ? window.SyntaxHighlighter.highlight(snp.code || '', snp.language || 'bash')
          : kernel.escapeHtml(snp.code || '');

        card.innerHTML = `
          <div class="snippet-card-header">
            <div style="min-width:0;flex:1">
              <div class="snippet-title">${kernel.escapeHtml(snp.title)}</div>
              ${snp.description ? `<div class="snippet-desc">${kernel.escapeHtml(snp.description)}</div>` : ''}
            </div>
            <span class="tag snippet-lang-badge">${kernel.escapeHtml(snp.language || 'text')}</span>
          </div>

          <div class="snippet-code-box">
            <div class="snippet-code-toolbar">
              <span class="mono muted" style="font-size:11px">snippets/${kernel.escapeHtml(snp.filename)}</span>
              <button type="button" class="btn btn-primary btn-xs" data-snp-copy>Copy</button>
            </div>
            <pre class="snippet-pre"><code class="syntax-code">${highlightedCardCode}</code></pre>
          </div>

          <div class="snippet-card-footer">
            <div class="host-tags-wrap">${tagsHtml}</div>
            <div class="snippet-actions">
              <button type="button" class="btn btn-xs" data-snp-edit>Edit</button>
              <button type="button" class="btn btn-xs btn-danger" data-snp-delete>&times;</button>
            </div>
          </div>
        `;

        card.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          const selectedText = window.getSelection ? String(window.getSelection()) : '';
          if (selectedText && selectedText.trim().length > 0) return;
          this.openSnippetViewerModal(snp);
        });

        const copyBtn = card.querySelector('[data-snp-copy]');
        copyBtn.addEventListener('click', async () => {
          const ok = await kernel.copyText(snp.code || '', `Copied: ${snp.title}`);
          if (ok) {
            copyBtn.textContent = 'Copied!';
            setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
          }
        });

        card.querySelectorAll('[data-snp-tag]').forEach((tagBtn) => {
          tagBtn.addEventListener('click', () => {
            this._filters.tag = tagBtn.dataset.snpTag;
            this.renderTagBar();
            this.renderGrid();
          });
        });

        card.querySelector('[data-snp-edit]').addEventListener('click', () => this.openSnippetModal(snp));

        card.querySelector('[data-snp-delete]').addEventListener('click', async () => {
          if (!confirm(`Delete snippet "${snp.title}" (snippets/${snp.filename})?`)) return;
          try {
            await storage.deleteSnippet(snp.filename);
            kernel.toast(`Deleted ${snp.filename}`, 'info');
          } catch (err) {
            kernel.toast(`Delete failed: ${err.message}`, 'error');
          }
        });

        grid.appendChild(card);
      }
    },

    async openSnippetViewerModal(snp) {
      const { kernel, storage } = this._ctx;
      let rawMd = '';
      try {
        rawMd = await storage.readSnippetRaw(snp.filename);
      } catch (err) {
        rawMd = `// Could not read raw file: ${err.message}\n\n${snp.code || ''}`;
      }

      let viewMode = 'formatted';
      const tags = Array.isArray(snp.tags) ? snp.tags : [];
      const wrap = document.createElement('div');
      wrap.style.display = 'flex';
      wrap.style.flexDirection = 'column';
      wrap.style.gap = '12px';

      wrap.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="tag snippet-lang-badge">${kernel.escapeHtml(snp.language || 'text')}</span>
            <span class="mono muted" style="font-size:12px">snippets/${kernel.escapeHtml(snp.filename)}</span>
          </div>
          <div class="segmented-toggle" role="tablist" aria-label="Snippet view mode">
            <button type="button" class="segmented-btn active" id="snp-view-formatted">Formatted</button>
            <button type="button" class="segmented-btn" id="snp-view-raw">Raw .md</button>
          </div>
        </div>

        <div id="snp-viewer-meta">
          ${snp.description ? `<div class="muted" style="font-size:13px;margin-bottom:8px">${kernel.escapeHtml(snp.description)}</div>` : ''}
          ${tags.length ? `<div class="host-tags-wrap">${tags.map((t) => `<span class="tag tag-chip">#${kernel.escapeHtml(t)}</span>`).join('')}</div>` : ''}
        </div>

        <pre class="snippet-viewer-pre"><code id="snp-viewer-code" class="syntax-code"></code></pre>

        <div class="form-actions" style="justify-content:space-between;margin-top:4px">
          <div class="muted mono" style="font-size:11.5px">Updated ${new Date(snp.updatedAt || snp.lastModified || Date.now()).toLocaleString()}</div>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn btn-secondary" id="snp-view-close">Close</button>
            <button type="button" class="btn btn-secondary" id="snp-view-copy">Copy Code</button>
            <button type="button" class="btn btn-primary" id="snp-view-edit">Edit</button>
          </div>
        </div>
      `;

      const codeEl = wrap.querySelector('#snp-viewer-code');
      const metaEl = wrap.querySelector('#snp-viewer-meta');
      const btnFmt = wrap.querySelector('#snp-view-formatted');
      const btnRaw = wrap.querySelector('#snp-view-raw');
      const btnCopy = wrap.querySelector('#snp-view-copy');

      const syncView = () => {
        if (viewMode === 'raw') {
          codeEl.innerHTML = window.SyntaxHighlighter
            ? window.SyntaxHighlighter.highlight(rawMd, 'markdown')
            : kernel.escapeHtml(rawMd);
          metaEl.classList.add('hidden');
          btnFmt.classList.remove('active');
          btnRaw.classList.add('active');
          btnCopy.textContent = 'Copy Raw .md';
        } else {
          const rawCode = snp.code || '';
          codeEl.innerHTML = window.SyntaxHighlighter
            ? window.SyntaxHighlighter.highlight(rawCode, snp.language || 'bash')
            : kernel.escapeHtml(rawCode);
          metaEl.classList.remove('hidden');
          btnRaw.classList.remove('active');
          btnFmt.classList.add('active');
          btnCopy.textContent = 'Copy Code';
        }
      };

      btnFmt.addEventListener('click', () => { viewMode = 'formatted'; syncView(); });
      btnRaw.addEventListener('click', () => { viewMode = 'raw'; syncView(); });
      btnCopy.addEventListener('click', async () => {
        const text = viewMode === 'raw' ? rawMd : (snp.code || '');
        const label = viewMode === 'raw' ? `Copied raw snippets/${snp.filename}` : `Copied: ${snp.title}`;
        const ok = await kernel.copyText(text, label);
        if (ok) {
          const prev = btnCopy.textContent;
          btnCopy.textContent = 'Copied!';
          setTimeout(() => { btnCopy.textContent = prev; }, 1400);
        }
      });
      wrap.querySelector('#snp-view-edit').addEventListener('click', () => {
        this.openSnippetModal(snp);
      });
      wrap.querySelector('#snp-view-close').addEventListener('click', () => kernel.closeModal());

      syncView();
      kernel.openModal(snp.title || snp.filename, wrap, { size: 'lg' });
    },

    openSnippetModal(existing = null) {
      const { kernel, storage } = this._ctx;
      const isEdit = Boolean(existing);
      const existingTags = Array.isArray(existing?.tags) ? existing.tags.join(', ') : '';
      const knownTags = this.getAllTagCounts().map((t) => t.label);
      const langOptions = LANGUAGES.includes(existing?.language)
        ? LANGUAGES
        : existing?.language
          ? [existing.language, ...LANGUAGES]
          : LANGUAGES;

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field full">
            <label for="snp-f-title">Title *</label>
            <input id="snp-f-title" class="input" type="text" required value="${kernel.escapeHtml(existing?.title || '')}" placeholder="e.g., Check TLS Cert Expiry">
          </div>
          <div class="form-field">
            <label for="snp-f-lang">Language / Shell</label>
            <select id="snp-f-lang" class="select mono">
              ${langOptions.map((l) => `<option value="${kernel.escapeHtml(l)}" ${(existing?.language || 'bash') === l ? 'selected' : ''}>${kernel.escapeHtml(l)}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label for="snp-f-tags">Tags (comma-separated)</label>
            <input id="snp-f-tags" class="input mono" list="snp-known-tags" type="text" value="${kernel.escapeHtml(existingTags)}" placeholder="tls, openssl, nginx">
            <datalist id="snp-known-tags">
              ${knownTags.map((t) => `<option value="${kernel.escapeHtml(t)}">`).join('')}
            </datalist>
          </div>
          <div class="form-field full">
            <label for="snp-f-desc">Description</label>
            <input id="snp-f-desc" class="input" type="text" value="${kernel.escapeHtml(existing?.description || '')}" placeholder="Short note on when to use this command...">
          </div>
          <div class="form-field full">
            <label for="snp-f-code">Code / Command *</label>
            <textarea id="snp-f-code" class="textarea mono" rows="7" required spellcheck="false" placeholder="Paste command or snippet here...">${kernel.escapeHtml(existing?.code || '')}</textarea>
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="snp-f-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Snippet' : 'Create Snippet'}</button>
        </div>
      `;

      const codeTa = form.querySelector('#snp-f-code');
      codeTa.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = codeTa.selectionStart;
          const end = codeTa.selectionEnd;
          codeTa.value = codeTa.value.slice(0, s) + '  ' + codeTa.value.slice(end);
          codeTa.selectionStart = s + 2;
          codeTa.selectionEnd = s + 2;
        }
      });

      form.querySelector('#snp-f-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = form.querySelector('#snp-f-title').value.trim();
        const code = codeTa.value;
        if (!title || !code.trim()) return;
        try {
          await storage.saveSnippet({
            ...(existing || {}),
            title,
            language: form.querySelector('#snp-f-lang').value,
            tags: form.querySelector('#snp-f-tags').value,
            description: form.querySelector('#snp-f-desc').value.trim(),
            code
          });
          kernel.closeModal();
          kernel.toast(isEdit ? 'Snippet updated' : 'Snippet saved to snippets/', 'success');
        } catch (err) {
          kernel.toast(`Save failed: ${err.message}`, 'error');
        }
      });

      kernel.openModal(isEdit ? `Edit Snippet: ${existing.title}` : 'New Code Snippet / Command', form, { size: 'lg' });
    }
  });
})();
