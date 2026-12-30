(() => {
  'use strict';

  const MODULE_ID = 'accounts';

  function csvEscape(val) {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function safeHttpUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    try {
      const parsed = new URL(s);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch (_) {
      // ignore invalid URLs
    }
    return null;
  }

  function generateStrongPassword(length = 20) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*()-_=+';
    const out = [];
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const buf = new Uint32Array(length);
      crypto.getRandomValues(buf);
      for (let i = 0; i < length; i++) {
        out.push(chars[buf[i] % chars.length]);
      }
    } else {
      for (let i = 0; i < length; i++) {
        out.push(chars[Math.floor(Math.random() * chars.length)]);
      }
    }
    return out.join('');
  }

  function compareAccounts(a, b, key, dir = 'asc') {
    const mult = dir === 'desc' ? -1 : 1;
    let cmp = 0;
    if (key === 'tags') {
      const ta = (Array.isArray(a.tags) ? a.tags : []).join(', ');
      const tb = (Array.isArray(b.tags) ? b.tags : []).join(', ');
      if (!ta && !tb) cmp = 0;
      else if (!ta) return 1;
      else if (!tb) return -1;
      else cmp = ta.localeCompare(tb, undefined, { numeric: true, sensitivity: 'base' });
    } else {
      const sa = String(a[key] ?? '');
      const sb = String(b[key] ?? '');
      if (!sa && !sb) cmp = 0;
      else if (!sa) return 1;
      else if (!sb) return -1;
      else cmp = sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
    }
    if (cmp === 0 && key !== 'service') {
      cmp = String(a.service || '').localeCompare(String(b.service || ''), undefined, { numeric: true, sensitivity: 'base' });
    }
    return cmp * mult;
  }

  window.AccountsUtils = {
    compareAccounts,
    safeHttpUrl,
    generateStrongPassword
  };

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Accounts',
    order: 35,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="M10.85 12.15 19 4"/><path d="m18 5 2 2"/><path d="m15 8 2 2"/></svg>',

    getBadge(ctx) {
      if (!ctx.storage || !ctx.storage.isConnected()) return null;
      const count = ctx.storage.getAccounts().length;
      if (count > 0) {
        return { text: String(count), variant: 'default' };
      }
      return null;
    },

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._filters = { search: '', tag: 'ALL' };
      this._sort = { key: 'service', dir: 'asc' };
      this._revealedIds = new Set();

      ctx.onCleanup(ctx.bus.on('accounts:updated', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.renderTagBar();
          this.renderTable();
          this.updateVaultBanner();
        }
      }));
      ctx.onCleanup(ctx.bus.on('vault:locked', () => {
        this._revealedIds.clear();
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.renderTable();
          this.updateVaultBanner();
        }
      }));
      ctx.onCleanup(ctx.bus.on('vault:unlocked', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.renderTable();
          this.updateVaultBanner();
        }
      }));
    },

    onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      if (ctx.params) {
        if (typeof ctx.params.search === 'string') {
          this._filters.search = ctx.params.search;
        }
        if (typeof ctx.params.tag === 'string') {
          this._filters.tag = ctx.params.tag;
        }
      }
      this.renderShell();
      this.renderTagBar();
      this.renderTable();
      this.updateVaultBanner();
      if (ctx.params && ctx.params.openNewModal) {
        this.openAccountModal();
      }
    },

    renderShell() {
      const { kernel } = this._ctx;

      this._container.innerHTML = `
        <div class="view-header view-header-compact">
          <div class="toolbar">
            <input id="acc-search" class="input" style="width:240px" type="search" placeholder="Search service, user, URL, #tag..." value="${kernel.escapeHtml(this._filters.search)}">
            <button id="acc-vault-btn" class="btn btn-secondary btn-sm" type="button"></button>
            <button id="acc-export-csv" class="btn btn-secondary btn-sm" type="button" title="Export account metadata (passwords excluded)">Export CSV</button>
            <button id="acc-add-btn" class="btn btn-primary btn-sm" type="button">+ Add Account</button>
          </div>
        </div>
        <div id="acc-tag-bar" class="acc-tag-bar"></div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th class="sortable-th" data-sort-key="service">Service / Account <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="username">Username / Email <span class="sort-ind"></span></th>
                <th>Password (Vault)</th>
                <th class="sortable-th" data-sort-key="url">URL <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="tags">#Tags <span class="sort-ind"></span></th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="acc-tbody"></tbody>
          </table>
        </div>
      `;

      const searchEl = this._container.querySelector('#acc-search');
      searchEl.addEventListener('input', () => {
        this._filters.search = searchEl.value;
        this.renderTable();
      });

      this._container.querySelector('#acc-vault-btn').addEventListener('click', () => {
        kernel.openVaultModal(() => {
          this.renderTable();
          this.updateVaultBanner();
        });
      });

      this._container.querySelector('#acc-export-csv').addEventListener('click', () => {
        this.exportCsv();
      });

      this._container.querySelector('#acc-add-btn').addEventListener('click', () => {
        this.openAccountModal();
      });

      this._container.querySelectorAll('th[data-sort-key]').forEach((th) => {
        th.addEventListener('click', () => {
          const key = th.dataset.sortKey;
          if (this._sort.key === key) {
            this._sort.dir = this._sort.dir === 'asc' ? 'desc' : 'asc';
          } else {
            this._sort.key = key;
            this._sort.dir = 'asc';
          }
          this.renderTable();
        });
      });
    },

    updateVaultBanner() {
      const { storage } = this._ctx;
      const btn = this._container?.querySelector('#acc-vault-btn');
      if (!btn || !storage) return;
      if (!storage.isVaultEnabled()) {
        btn.textContent = 'Setup Vault';
        btn.className = 'btn btn-secondary btn-sm';
        btn.title = 'Enable Master Password Vault to store encrypted account passwords';
      } else if (storage.isVaultUnlocked()) {
        btn.textContent = 'Vault Unlocked';
        btn.className = 'btn btn-sm vault-pill-unlocked';
        btn.title = 'Vault is unlocked — click to lock or change master password';
      } else {
        btn.textContent = 'Unlock Vault';
        btn.className = 'btn btn-sm vault-pill-locked';
        btn.title = 'Vault is locked — click to reveal or copy encrypted passwords';
      }
    },

    renderTagBar() {
      const { kernel, storage } = this._ctx;
      const bar = this._container?.querySelector('#acc-tag-bar');
      if (!bar) return;

      const accounts = storage.getAccounts();
      const counts = new Map();
      for (const acc of accounts) {
        const seen = new Set();
        for (const raw of (Array.isArray(acc.tags) ? acc.tags : [])) {
          const t = String(raw || '').trim();
          if (!t) continue;
          const lower = t.toLowerCase();
          if (seen.has(lower)) continue;
          seen.add(lower);
          const entry = counts.get(lower) || { label: t, count: 0 };
          entry.count += 1;
          counts.set(lower, entry);
        }
      }

      if (this._filters.tag !== 'ALL' && !counts.has(this._filters.tag.toLowerCase())) {
        this._filters.tag = 'ALL';
      }

      const sortedTags = Array.from(counts.values()).sort((a, b) =>
        b.count - a.count || a.label.localeCompare(b.label)
      );

      bar.innerHTML = '';
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = `acc-tag-pill ${this._filters.tag === 'ALL' ? 'active' : ''}`;
      allBtn.textContent = `All (${accounts.length})`;
      allBtn.addEventListener('click', () => {
        this._filters.tag = 'ALL';
        this.renderTagBar();
        this.renderTable();
      });
      bar.appendChild(allBtn);

      for (const item of sortedTags) {
        const isActive = this._filters.tag !== 'ALL' && this._filters.tag.toLowerCase() === item.label.toLowerCase();
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `acc-tag-pill ${isActive ? 'active' : ''}`;
        btn.dataset.tagFilter = item.label;
        btn.innerHTML = `#${kernel.escapeHtml(item.label)} <span class="acc-tag-count">${item.count}</span>`;
        btn.addEventListener('click', () => {
          this._filters.tag = isActive ? 'ALL' : item.label;
          this.renderTagBar();
          this.renderTable();
        });
        bar.appendChild(btn);
      }
    },

    updateSortIndicators() {
      if (!this._container) return;
      this._container.querySelectorAll('th[data-sort-key]').forEach((th) => {
        const ind = th.querySelector('.sort-ind');
        const active = this._sort.key === th.dataset.sortKey;
        th.classList.toggle('sort-active', active);
        th.setAttribute('aria-sort', active ? (this._sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
        if (ind) {
          ind.textContent = active ? (this._sort.dir === 'asc' ? '▲' : '▼') : '⇅';
        }
      });
    },

    getFilteredAccounts() {
      const { storage } = this._ctx;
      const rawQ = this._filters.search.trim().toLowerCase();
      const qTag = rawQ.startsWith('#') ? rawQ.slice(1) : rawQ;
      const activeTag = this._filters.tag !== 'ALL' ? this._filters.tag.toLowerCase() : null;

      const filtered = storage.getAccounts().filter((acc) => {
        const tags = Array.isArray(acc.tags) ? acc.tags : [];
        if (activeTag && !tags.some((t) => t.toLowerCase() === activeTag)) {
          return false;
        }
        if (rawQ) {
          const tagsText = tags.join(' ').toLowerCase();
          const tagsHash = tags.map((t) => `#${t}`).join(' ').toLowerCase();
          const hay = `${acc.service} ${acc.username} ${acc.url} ${acc.notes} ${tagsText} ${tagsHash}`.toLowerCase();
          if (!hay.includes(rawQ) && !(qTag && tagsText.includes(qTag))) {
            return false;
          }
        }
        return true;
      });

      if (this._sort && this._sort.key) {
        filtered.sort((a, b) => compareAccounts(a, b, this._sort.key, this._sort.dir));
      }
      return filtered;
    },

    renderTable() {
      const { kernel, storage } = this._ctx;
      const tbody = this._container?.querySelector('#acc-tbody');
      if (!tbody) return;

      this.updateSortIndicators();
      const rows = this.getFilteredAccounts();
      const vaultUnlocked = storage.isVaultUnlocked();

      if (rows.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="6" class="muted" style="text-align:center;padding:28px">
              No accounts match your filter. Click <strong>+ Add Account</strong> to store encrypted credentials with <code>#tags</code>.
            </td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = '';
      for (const acc of rows) {
        const tr = document.createElement('tr');
        tr.className = 'inv-row-clickable';
        tr.dataset.accountId = acc.id;

        const tagsHtml = (Array.isArray(acc.tags) && acc.tags.length > 0)
          ? `<div class="host-tags">${acc.tags.map((t) => `<button type="button" class="tag tag-host-pill" data-chip-tag="${kernel.escapeHtml(t)}" title="Filter by #${kernel.escapeHtml(t)}">#${kernel.escapeHtml(t)}</button>`).join('')}</div>`
          : '<span class="muted">—</span>';

        const href = safeHttpUrl(acc.url);
        let urlHtml = '<span class="muted">—</span>';
        if (href) {
          const displayUrl = acc.url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
          urlHtml = `<a class="acc-url-link mono" href="${kernel.escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="Open ${kernel.escapeHtml(href)}">${kernel.escapeHtml(displayUrl)}</a>`;
        } else if (acc.url) {
          urlHtml = `<span class="mono muted">${kernel.escapeHtml(acc.url)}</span>`;
        }

        let pwdCellHtml = '<span class="muted">—</span>';
        if (acc.hasPassword) {
          if (!vaultUnlocked) {
            pwdCellHtml = `
              <div class="pwd-cell">
                <span class="mono muted">&bull;&bull;&bull;&bull;&bull;&bull;</span>
                <button class="btn btn-xs" type="button" data-pwd-unlock title="Unlock Vault to view or copy">Unlock</button>
              </div>
            `;
          } else {
            const isRevealed = this._revealedIds.has(acc.id);
            const plain = isRevealed ? storage.getAccountPassword(acc.id) : '';
            pwdCellHtml = `
              <div class="pwd-cell">
                <span class="mono ${isRevealed ? 'pwd-revealed' : 'muted'}">${isRevealed ? kernel.escapeHtml(plain) : '&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;'}</span>
                <button class="btn btn-xs" type="button" data-pwd-toggle>${isRevealed ? 'Hide' : 'Show'}</button>
                <button class="btn btn-xs" type="button" data-pwd-copy>Copy</button>
              </div>
            `;
          }
        }

        tr.innerHTML = `
          <td>
            <div class="acc-service-name">${kernel.escapeHtml(acc.service)}</div>
            ${acc.notes ? `<div class="acc-notes-preview muted" title="${kernel.escapeHtml(acc.notes)}">${kernel.escapeHtml(acc.notes)}</div>` : ''}
          </td>
          <td class="mono">${acc.username ? kernel.escapeHtml(acc.username) : '<span class="muted">—</span>'}</td>
          <td>${pwdCellHtml}</td>
          <td>${urlHtml}</td>
          <td>${tagsHtml}</td>
          <td>
            <div class="ssh-actions">
              ${acc.username ? `<button class="btn btn-xs" type="button" data-copy-user title="Copy username">Copy User</button>` : ''}
              ${acc.hasPassword ? `<button class="btn btn-xs" type="button" data-quick-copy-pwd title="Copy password">Copy Pwd</button>` : ''}
              <button class="btn btn-xs" type="button" data-duplicate title="Duplicate into new account">Dup</button>
              <button class="btn btn-xs btn-danger" type="button" data-delete title="Delete account">Del</button>
            </div>
          </td>
        `;

        tr.querySelector('[data-pwd-unlock]')?.addEventListener('click', () => {
          kernel.openVaultModal(() => {
            this.renderTable();
            this.updateVaultBanner();
          });
        });

        tr.querySelector('[data-pwd-toggle]')?.addEventListener('click', () => {
          if (this._revealedIds.has(acc.id)) this._revealedIds.delete(acc.id);
          else this._revealedIds.add(acc.id);
          this.renderTable();
        });

        const copyAccountPwd = () => {
          if (!storage.isVaultUnlocked()) {
            kernel.openVaultModal(() => {
              try {
                const plain = storage.getAccountPassword(acc.id);
                if (plain) kernel.copyText(plain, `Copied password for ${acc.service}`);
              } catch (_) {
                // ignore
              }
              this.renderTable();
              this.updateVaultBanner();
            });
            return;
          }
          try {
            const plain = storage.getAccountPassword(acc.id);
            if (!plain) {
              kernel.toast('No password stored for this account', 'info');
              return;
            }
            kernel.copyText(plain, `Copied password for ${acc.service}`);
          } catch (err) {
            kernel.openVaultModal(() => this.renderTable());
          }
        };

        tr.querySelector('[data-pwd-copy]')?.addEventListener('click', copyAccountPwd);
        tr.querySelector('[data-quick-copy-pwd]')?.addEventListener('click', copyAccountPwd);

        tr.querySelector('[data-copy-user]')?.addEventListener('click', () => {
          kernel.copyText(acc.username, `Copied username: ${acc.username}`);
        });

        tr.querySelectorAll('[data-chip-tag]').forEach((chip) => {
          chip.addEventListener('click', () => {
            const tag = chip.dataset.chipTag;
            this._filters.tag = (this._filters.tag.toLowerCase() === tag.toLowerCase()) ? 'ALL' : tag;
            this.renderTagBar();
            this.renderTable();
          });
        });

        tr.querySelector('[data-duplicate]').addEventListener('click', () => {
          this.openAccountModal(acc, { isDuplicate: true });
        });

        tr.querySelector('[data-delete]').addEventListener('click', () => {
          if (confirm(`Delete account "${acc.service}"${acc.username ? ` (${acc.username})` : ''}?`)) {
            this._revealedIds.delete(acc.id);
            storage.deleteAccount(acc.id);
            kernel.toast('Account removed', 'info');
          }
        });

        tr.addEventListener('click', (e) => {
          if (e.target.closest('button, a, input, label, .ssh-actions')) return;
          const selectedText = window.getSelection ? String(window.getSelection()) : '';
          if (selectedText && selectedText.trim().length > 0) return;
          this.openAccountModal(acc);
        });

        tbody.appendChild(tr);
      }
    },

    exportCsv() {
      const { kernel } = this._ctx;
      const rows = this.getFilteredAccounts();
      // Strictly never export plaintext passwords to CSV
      const headers = ['Service', 'Username', 'URL', 'Tags', 'Has Vault Password', 'Notes'];
      const lines = [
        headers.map(csvEscape).join(','),
        ...rows.map((a) => [
          a.service,
          a.username,
          a.url,
          Array.isArray(a.tags) ? a.tags.map((t) => `#${t}`).join('; ') : '',
          a.hasPassword ? 'Yes (Encrypted)' : 'No',
          a.notes
        ].map(csvEscape).join(','))
      ];

      const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      a.href = url;
      a.download = `accounts_${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      kernel.toast(`Exported ${rows.length} account(s) to CSV (passwords excluded)`, 'success');
    },

    openAccountModal(existingAccount = null, options = {}) {
      const { kernel, storage } = this._ctx;
      const isDuplicate = Boolean(existingAccount && options && options.isDuplicate === true);
      const isDraft = Boolean(existingAccount && options && options.isDraft === true);
      const isEdit = Boolean(existingAccount && !isDuplicate && !isDraft);
      const initialService = isDuplicate
        ? `${existingAccount.service}-copy`
        : (existingAccount?.service || '');
      const existingTags = Array.isArray(existingAccount?.tags) ? existingAccount.tags.join(', ') : '';
      const vaultEnabled = storage.isVaultEnabled();
      const vaultUnlocked = storage.isVaultUnlocked();
      const existingPwd = (isEdit && vaultUnlocked && existingAccount.hasPassword)
        ? storage.getAccountPassword(existingAccount.id)
        : '';

      let passwordFieldHtml;
      if (vaultEnabled && vaultUnlocked) {
        const pwdPlaceholder = isDuplicate
          ? 'Password is not copied — enter a new password or leave blank'
          : 'Enter password (encrypted via AES-GCM-256) or leave blank';
        passwordFieldHtml = `
          <div style="display:flex;gap:6px">
            <input id="acc-f-pwd" class="input mono" type="password" autocomplete="new-password" style="flex:1" value="${kernel.escapeHtml(existingPwd)}" placeholder="${kernel.escapeHtml(pwdPlaceholder)}">
            <button type="button" class="btn btn-secondary btn-sm" id="acc-f-pwd-gen" title="Generate 20-char random password">Generate</button>
            <button type="button" class="btn btn-secondary btn-sm" id="acc-f-pwd-toggle">Show</button>
          </div>
        `;
      } else if (vaultEnabled && !vaultUnlocked) {
        const lockedHint = isDuplicate
          ? 'Vault is locked. Password is not copied — unlock to set a new password.'
          : `Vault is locked${isEdit && existingAccount?.hasPassword ? ' (encrypted password saved)' : ''}. Unlock to view or edit password.`;
        passwordFieldHtml = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:var(--radius-md);background:var(--bg-inset);border:1px solid var(--border-default)">
            <span class="muted" style="font-size:12px">${kernel.escapeHtml(lockedHint)}</span>
            <button type="button" class="btn btn-xs btn-primary" id="acc-f-unlock-vault">Unlock Vault</button>
          </div>
        `;
      } else {
        passwordFieldHtml = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:var(--radius-md);background:var(--bg-inset);border:1px solid var(--border-default)">
            <span class="muted" style="font-size:12px">Enable Master Password Vault to encrypt account passwords locally.</span>
            <button type="button" class="btn btn-xs btn-primary" id="acc-f-setup-vault">Setup Vault</button>
          </div>
        `;
      }

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field">
            <label for="acc-f-service">Service / Account Name *</label>
            <input id="acc-f-service" class="input" type="text" required value="${kernel.escapeHtml(initialService)}" placeholder="e.g., AWS Prod Console, Cloudflare, vCenter">
          </div>
          <div class="form-field">
            <label for="acc-f-username">Username / Email</label>
            <input id="acc-f-username" class="input mono" type="text" value="${kernel.escapeHtml(existingAccount?.username || '')}" placeholder="admin@company.com">
          </div>
          <div class="form-field">
            <label for="acc-f-url">Portal URL</label>
            <input id="acc-f-url" class="input mono" type="url" value="${kernel.escapeHtml(existingAccount?.url || '')}" placeholder="https://console.example.com">
          </div>
          <div class="form-field">
            <label for="acc-f-tags">#Tags (comma-separated)</label>
            <input id="acc-f-tags" class="input mono" type="text" value="${kernel.escapeHtml(existingTags)}" placeholder="prod, cloud, mfa, firewall">
          </div>
          <div class="form-field full">
            <label for="acc-f-pwd">Password (Encrypted in Vault &bull; Never written to plaintext or CSV)</label>
            ${passwordFieldHtml}
          </div>
          <div class="form-field full">
            <label for="acc-f-notes">Notes (MFA backup hint, tenant ID, recovery contact)</label>
            <textarea id="acc-f-notes" class="textarea" rows="4" placeholder="Tenant ID, SSO notes, break-glass policy...">${kernel.escapeHtml(existingAccount?.notes || '')}</textarea>
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="acc-f-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Account' : (isDuplicate ? 'Create Duplicate' : 'Add Account')}</button>
        </div>
      `;

      const pwdInput = form.querySelector('#acc-f-pwd');
      const pwdToggle = form.querySelector('#acc-f-pwd-toggle');
      const pwdGen = form.querySelector('#acc-f-pwd-gen');
      if (pwdInput && pwdToggle) {
        pwdToggle.addEventListener('click', () => {
          const isHidden = pwdInput.type === 'password';
          pwdInput.type = isHidden ? 'text' : 'password';
          pwdToggle.textContent = isHidden ? 'Hide' : 'Show';
        });
      }
      if (pwdInput && pwdGen) {
        pwdGen.addEventListener('click', () => {
          pwdInput.value = generateStrongPassword(20);
          pwdInput.type = 'text';
          if (pwdToggle) pwdToggle.textContent = 'Hide';
        });
      }

      const captureDraftAndUnlock = () => {
        const draft = {
          ...(existingAccount || {}),
          service: form.querySelector('#acc-f-service')?.value.trim() || initialService,
          username: form.querySelector('#acc-f-username')?.value.trim() || '',
          url: form.querySelector('#acc-f-url')?.value.trim() || '',
          tags: String(form.querySelector('#acc-f-tags')?.value || '').split(',').map((t) => t.replace(/^#+/, '').trim()).filter(Boolean),
          notes: form.querySelector('#acc-f-notes')?.value.trim() || ''
        };
        kernel.openVaultModal(() => this.openAccountModal(
          isEdit ? { ...existingAccount, ...draft } : draft,
          isEdit ? {} : { isDraft: true }
        ));
      };

      form.querySelector('#acc-f-unlock-vault')?.addEventListener('click', captureDraftAndUnlock);
      form.querySelector('#acc-f-setup-vault')?.addEventListener('click', captureDraftAndUnlock);
      form.querySelector('#acc-f-cancel').addEventListener('click', () => kernel.closeModal());

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const service = form.querySelector('#acc-f-service').value.trim();
        if (!service) return;

        // Strip leading '#' from any #tag entries so tags normalize consistently
        const rawTags = form.querySelector('#acc-f-tags').value
          .split(',')
          .map((t) => t.trim().replace(/^#+/, '').trim())
          .filter(Boolean);

        const baseRecord = isEdit ? { ...existingAccount } : {};
        const saved = storage.saveAccount({
          ...baseRecord,
          ...(isEdit ? {} : { hasPassword: false }),
          service,
          username: form.querySelector('#acc-f-username').value.trim(),
          url: form.querySelector('#acc-f-url').value.trim(),
          tags: rawTags,
          notes: form.querySelector('#acc-f-notes').value.trim()
        });

        if (pwdInput && storage.isVaultUnlocked()) {
          if (isEdit || pwdInput.value.length > 0) {
            try {
              await storage.setAccountPassword(saved.id, pwdInput.value);
            } catch (err) {
              kernel.toast(`Account saved, but password update failed: ${err.message}`, 'error', 4500);
              return;
            }
          }
        }

        kernel.closeModal();
        kernel.toast(isEdit ? 'Account updated' : (isDuplicate ? 'Account duplicated' : 'Account added'), 'success');
      });

      const modalTitle = isEdit
        ? `Edit Account: ${existingAccount.service}`
        : (isDuplicate ? `Duplicate Account: ${existingAccount.service}` : 'Add Account');
      kernel.openModal(modalTitle, form, { size: 'lg' });
    }
  });
})();
