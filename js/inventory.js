(() => {
  'use strict';

  const MODULE_ID = 'inventory';
  const KNOWN_ENV_CLASSES = new Set(['prod', 'uat', 'dev', 'infra']);

  function daysUntil(dateStr) {
    if (!dateStr) return null;
    const target = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(target.getTime())) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  }

  function buildSshUri(host) {
    const user = encodeURIComponent(host.sshUser || 'root');
    const port = Number(host.sshPort) || 22;
    return `ssh://${user}@${host.ip}:${port}`;
  }

  function buildSshCommand(host) {
    const user = host.sshUser || 'root';
    const port = Number(host.sshPort) || 22;
    return `ssh -p ${port} ${user}@${host.ip}`;
  }

  function envClass(envName) {
    const key = String(envName || '').trim().toLowerCase();
    return KNOWN_ENV_CLASSES.has(key) ? `env-${key}` : 'env-custom';
  }

  function csvEscape(val) {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function ipToSortKey(ip) {
    const m = String(ip || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return null;
    const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (nums.some((n) => n < 0 || n > 255)) return null;
    return (((nums[0] * 256 + nums[1]) * 256 + nums[2]) * 256) + nums[3];
  }

  function compareHosts(a, b, key, dir = 'asc') {
    const mult = dir === 'desc' ? -1 : 1;
    let cmp = 0;

    if (key === 'ip') {
      const ka = ipToSortKey(a.ip);
      const kb = ipToSortKey(b.ip);
      if (ka !== null && kb !== null) {
        cmp = ka - kb;
      } else if (ka !== null) {
        return -1;
      } else if (kb !== null) {
        return 1;
      } else {
        cmp = String(a.ip || '').localeCompare(String(b.ip || ''), undefined, { numeric: true, sensitivity: 'base' });
      }
    } else if (key === 'sshPort') {
      cmp = (Number(a.sshPort) || 0) - (Number(b.sshPort) || 0);
    } else if (key === 'expiryDate') {
      const da = String(a.expiryDate || '').trim();
      const db = String(b.expiryDate || '').trim();
      if (!da && !db) cmp = 0;
      else if (!da) return 1; // empty expiry dates always sort last
      else if (!db) return -1;
      else cmp = da.localeCompare(db);
    } else if (key === 'tags') {
      const ta = (Array.isArray(a.tags) ? a.tags : []).join(', ');
      const tb = (Array.isArray(b.tags) ? b.tags : []).join(', ');
      if (!ta && !tb) cmp = 0;
      else if (!ta) return 1;
      else if (!tb) return -1;
      else cmp = ta.localeCompare(tb, undefined, { numeric: true, sensitivity: 'base' });
    } else {
      const sa = String(a[key] ?? '');
      const sb = String(b[key] ?? '');
      cmp = sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
    }

    if (cmp === 0 && key !== 'hostname') {
      cmp = String(a.hostname || '').localeCompare(String(b.hostname || ''), undefined, { numeric: true, sensitivity: 'base' });
    }
    return cmp * mult;
  }

  window.InventoryUtils = {
    ipToSortKey,
    compareHosts
  };

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'IT Inventory',
    order: 30,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="7" rx="1"/><rect x="2" y="14" width="20" height="7" rx="1"/><line x1="6" y1="6.5" x2="6.01" y2="6.5"/><line x1="6" y1="17.5" x2="6.01" y2="17.5"/></svg>',

    getBadge(ctx) {
      if (!ctx.storage || !ctx.storage.isConnected()) return null;
      const warnDays = Number(ctx.storage.getSettings().expiryWarningDays) || 30;
      const expiringCount = ctx.storage.getInventory().filter((h) => {
        const d = daysUntil(h.expiryDate);
        return d !== null && d <= warnDays;
      }).length;
      if (expiringCount > 0) {
        return { text: `${expiringCount} exp`, variant: 'warning' };
      }
      return null;
    },

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._filters = { search: '', env: 'ALL', expiringOnly: false };
      this._sort = { key: null, dir: 'asc' };
      this._revealedHostIds = new Set();
      this._selectedHostIds = new Set();
      this._isBulkUpdating = false;

      ctx.onCleanup(ctx.bus.on('inventory:updated', () => {
        if (this._isBulkUpdating) return;
        this._pruneSelectedHosts();
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.refreshEnvFilterOptions();
          this.renderTable();
        }
      }));
      ctx.onCleanup(ctx.bus.on('vault:locked', () => {
        this._revealedHostIds.clear();
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.renderTable();
        }
      }));
      ctx.onCleanup(ctx.bus.on('vault:unlocked', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.renderTable();
        }
      }));
    },

    _pruneSelectedHosts() {
      const storage = this._ctx?.storage;
      if (!storage || !storage.isConnected()) {
        this._selectedHostIds.clear();
        return;
      }
      const existingIds = new Set(storage.getInventory().map((h) => h.id));
      for (const id of Array.from(this._selectedHostIds)) {
        if (!existingIds.has(id)) this._selectedHostIds.delete(id);
      }
    },

    onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      if (ctx.params) {
        if (typeof ctx.params.search === 'string') {
          this._filters.search = ctx.params.search;
        }
        if (ctx.params.expiringOnly) {
          this._filters.expiringOnly = true;
        }
      }
      this._pruneSelectedHosts();
      this.renderShell();
      this.renderTable();
      if (ctx.params && ctx.params.openNewModal) {
        this.openHostModal();
      }
    },

    renderShell() {
      const { kernel, storage } = this._ctx;
      const warnDays = Number(storage.getSettings().expiryWarningDays) || 30;
      const environments = storage.getEnvironments();

      this._container.innerHTML = `
        <div class="view-header view-header-compact">
          <div class="toolbar">
            <input id="inv-search" class="input" style="width:230px" type="search" placeholder="Search host, IP, OS, #tag..." value="${kernel.escapeHtml(this._filters.search)}">
            <select id="inv-env-filter" class="select" style="width:135px">
              <option value="ALL">All Envs</option>
              ${environments.map((env) => `<option value="${kernel.escapeHtml(env)}" ${this._filters.env === env ? 'selected' : ''}>${kernel.escapeHtml(env)}</option>`).join('')}
            </select>
            <button id="inv-add-env-btn" class="btn btn-secondary btn-sm" type="button" title="Add custom Environment">+ Env</button>
            <label class="btn btn-secondary btn-sm" style="gap:6px;cursor:pointer">
              <input id="inv-expiring-toggle" type="checkbox" ${this._filters.expiringOnly ? 'checked' : ''}>
              <span>Expiring &le;${warnDays}d</span>
            </label>
            <button id="inv-export-csv" class="btn btn-secondary btn-sm" type="button">Export CSV</button>
            <button id="inv-add-btn" class="btn btn-primary btn-sm" type="button">+ Add Host</button>
          </div>
        </div>
        <div id="inv-bulk-bar" class="inv-bulk-bar hidden">
          <span id="inv-bulk-count" class="inv-bulk-count">0 selected</span>
          <div class="inv-bulk-actions">
            <button id="inv-bulk-edit-btn" class="btn btn-primary btn-sm" type="button">Bulk Edit</button>
            <button id="inv-bulk-clear-btn" class="btn btn-secondary btn-sm" type="button">Clear Selection</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th class="inv-select-cell">
                  <input id="inv-select-all" type="checkbox" aria-label="Select all visible hosts" title="Select all visible hosts">
                </th>
                <th class="sortable-th" data-sort-key="hostname">Hostname <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="ip">IP Address <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="sshUser">SSH User <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="sshPort">SSH Port <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="osModel">OS / Model <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="environment">Environment <span class="sort-ind"></span></th>
                <th class="sortable-th" data-sort-key="tags">Tags <span class="sort-ind"></span></th>
                <th>Password</th>
                <th class="sortable-th" data-sort-key="expiryDate">Expiry Date <span class="sort-ind"></span></th>
                <th>SSH &amp; Actions</th>
              </tr>
            </thead>
            <tbody id="inv-tbody"></tbody>
          </table>
        </div>
      `;

      const searchEl = this._container.querySelector('#inv-search');
      const envEl = this._container.querySelector('#inv-env-filter');
      const expEl = this._container.querySelector('#inv-expiring-toggle');
      const selectAllEl = this._container.querySelector('#inv-select-all');

      searchEl.addEventListener('input', () => {
        this._filters.search = searchEl.value;
        this.renderTable();
      });
      envEl.addEventListener('change', () => {
        this._filters.env = envEl.value;
        this.renderTable();
      });
      expEl.addEventListener('change', () => {
        this._filters.expiringOnly = expEl.checked;
        this.renderTable();
      });

      this._container.querySelectorAll('th[data-sort-key]').forEach((th) => {
        th.addEventListener('click', () => {
          const key = th.dataset.sortKey;
          if (this._sort.key === key) {
            if (this._sort.dir === 'asc') {
              this._sort.dir = 'desc';
            } else {
              this._sort.key = null;
              this._sort.dir = 'asc';
            }
          } else {
            this._sort.key = key;
            this._sort.dir = 'asc';
          }
          this.updateSortIndicators();
          this.renderTable();
        });
      });
      this.updateSortIndicators();

      selectAllEl.addEventListener('change', () => {
        const visibleRows = this.getFilteredHosts();
        if (selectAllEl.checked) {
          visibleRows.forEach((h) => this._selectedHostIds.add(h.id));
        } else {
          visibleRows.forEach((h) => this._selectedHostIds.delete(h.id));
        }
        this.renderTable();
      });

      this._container.querySelector('#inv-bulk-edit-btn').addEventListener('click', () => this.openBulkEditModal());
      this._container.querySelector('#inv-bulk-clear-btn').addEventListener('click', () => {
        this._selectedHostIds.clear();
        this.renderTable();
      });

      this._container.querySelector('#inv-add-env-btn').addEventListener('click', () => this.openAddEnvModal());
      this._container.querySelector('#inv-export-csv').addEventListener('click', () => this.exportCsv());
      this._container.querySelector('#inv-add-btn').addEventListener('click', () => this.openHostModal());
    },

    updateSortIndicators() {
      if (!this._container) return;
      this._container.querySelectorAll('th[data-sort-key]').forEach((th) => {
        const key = th.dataset.sortKey;
        const ind = th.querySelector('.sort-ind');
        const active = this._sort && this._sort.key === key;
        th.classList.toggle('is-sorted', active);
        th.setAttribute('aria-sort', active ? (this._sort.dir === 'desc' ? 'descending' : 'ascending') : 'none');
        if (ind) {
          ind.textContent = active ? (this._sort.dir === 'desc' ? '▼' : '▲') : '⇅';
        }
      });
    },

    updateBulkSelectionUi(visibleRows = []) {
      const bulkBar = this._container?.querySelector('#inv-bulk-bar');
      const countEl = this._container?.querySelector('#inv-bulk-count');
      const selectAllEl = this._container?.querySelector('#inv-select-all');
      const totalSelected = this._selectedHostIds.size;

      if (bulkBar && countEl) {
        bulkBar.classList.toggle('hidden', totalSelected === 0);
        const visibleSelectedCount = visibleRows.filter((h) => this._selectedHostIds.has(h.id)).length;
        const hiddenSelected = totalSelected - visibleSelectedCount;
        countEl.textContent = hiddenSelected > 0
          ? `${totalSelected} host(s) selected (${hiddenSelected} outside current filter)`
          : `${totalSelected} host(s) selected`;
      }

      if (selectAllEl) {
        if (visibleRows.length === 0) {
          selectAllEl.checked = false;
          selectAllEl.indeterminate = false;
          selectAllEl.disabled = true;
        } else {
          selectAllEl.disabled = false;
          const visibleSelected = visibleRows.filter((h) => this._selectedHostIds.has(h.id)).length;
          selectAllEl.checked = visibleSelected === visibleRows.length;
          selectAllEl.indeterminate = visibleSelected > 0 && visibleSelected < visibleRows.length;
        }
      }
    },

    refreshEnvFilterOptions() {
      const envEl = this._container?.querySelector('#inv-env-filter');
      if (!envEl) return;
      const { kernel, storage } = this._ctx;
      const environments = storage.getEnvironments();
      envEl.innerHTML = `<option value="ALL">All Envs</option>` +
        environments.map((env) => `<option value="${kernel.escapeHtml(env)}" ${this._filters.env === env ? 'selected' : ''}>${kernel.escapeHtml(env)}</option>`).join('');
    },

    getFilteredHosts() {
      const { storage } = this._ctx;
      const warnDays = Number(storage.getSettings().expiryWarningDays) || 30;
      const q = this._filters.search.trim().toLowerCase().replace(/^#/, '');

      const filtered = storage.getInventory().filter((h) => {
        if (this._filters.env !== 'ALL' && h.environment !== this._filters.env) return false;
        if (this._filters.expiringOnly) {
          const d = daysUntil(h.expiryDate);
          if (d === null || d > warnDays) return false;
        }
        if (q) {
          const tagsStr = Array.isArray(h.tags) ? h.tags.join(' ') : '';
          const hay = `${h.hostname} ${h.ip} ${h.sshUser} ${h.osModel} ${h.environment} ${tagsStr} ${h.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (this._sort && this._sort.key) {
        return filtered.slice().sort((a, b) => compareHosts(a, b, this._sort.key, this._sort.dir));
      }
      return filtered;
    },

    renderTable() {
      const { kernel, storage } = this._ctx;
      const tbody = this._container.querySelector('#inv-tbody');
      if (!tbody) return;

      this._pruneSelectedHosts();
      const warnDays = Number(storage.getSettings().expiryWarningDays) || 30;
      const rows = this.getFilteredHosts();

      if (rows.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="11" class="muted" style="text-align:center;padding:28px">
              No matching hosts found.
            </td>
          </tr>
        `;
        this.updateBulkSelectionUi(rows);
        return;
      }

      tbody.innerHTML = '';

      for (const host of rows) {
        const isSelected = this._selectedHostIds.has(host.id);
        const tr = document.createElement('tr');
        tr.className = `inv-row-clickable${isSelected ? ' inv-row-selected' : ''}`;
        const days = daysUntil(host.expiryDate);
        let expiryHtml = '<span class="muted">—</span>';
        if (host.expiryDate) {
          let cls = 'expiry-ok';
          let suffix = '';
          if (days !== null) {
            if (days < 0) {
              cls = 'expiry-expired';
              suffix = ` (expired ${Math.abs(days)}d)`;
            } else if (days <= 7) {
              cls = 'expiry-expired';
              suffix = ` (${days}d)`;
            } else if (days <= warnDays) {
              cls = 'expiry-soon';
              suffix = ` (${days}d)`;
            }
          }
          expiryHtml = `<span class="mono ${cls}">${kernel.escapeHtml(host.expiryDate)}${suffix}</span>`;
        }

        const sshUri = buildSshUri(host);
        const sshCmd = buildSshCommand(host);
        const eCls = envClass(host.environment);
        const tags = Array.isArray(host.tags) ? host.tags : [];
        const tagsHtml = tags.length > 0
          ? `<div class="host-tags-wrap">${tags.map((t) => `<button type="button" class="tag tag-chip" data-filter-tag="${kernel.escapeHtml(t)}" title="Filter by tag #${kernel.escapeHtml(t)}">#${kernel.escapeHtml(t)}</button>`).join('')}</div>`
          : '<span class="muted">—</span>';

        const vaultUnlocked = storage.isVaultUnlocked();
        let pwdHtml = '<span class="muted">—</span>';
        if (host.hasPassword) {
          if (vaultUnlocked) {
            const plainPwd = storage.getHostPassword(host.id);
            const revealed = this._revealedHostIds.has(host.id);
            pwdHtml = `
              <div class="ssh-actions">
                <span class="mono" style="font-size:12px">${kernel.escapeHtml(revealed ? plainPwd : '••••••••')}</span>
                <button class="btn btn-xs" type="button" data-pwd-toggle>${revealed ? 'Hide' : 'Show'}</button>
                <button class="btn btn-xs" type="button" data-pwd-copy>Copy</button>
              </div>
            `;
          } else {
            pwdHtml = `
              <div class="ssh-actions">
                <span class="mono muted" style="font-size:12px">Locked</span>
                <button class="btn btn-xs" type="button" data-pwd-unlock>Unlock</button>
              </div>
            `;
          }
        }

        tr.innerHTML = `
          <td class="inv-select-cell">
            <input type="checkbox" class="inv-row-checkbox" data-select-host="${kernel.escapeHtml(host.id)}" ${isSelected ? 'checked' : ''} aria-label="Select ${kernel.escapeHtml(host.hostname)}">
          </td>
          <td class="mono" style="font-weight:600" title="${kernel.escapeHtml(host.notes || '')}">${kernel.escapeHtml(host.hostname)}</td>
          <td class="mono">${kernel.escapeHtml(host.ip)}</td>
          <td class="mono">${kernel.escapeHtml(host.sshUser)}</td>
          <td class="mono">${kernel.escapeHtml(host.sshPort)}</td>
          <td>${kernel.escapeHtml(host.osModel || '—')}</td>
          <td><span class="tag ${eCls}">${kernel.escapeHtml(host.environment)}</span></td>
          <td>${tagsHtml}</td>
          <td>${pwdHtml}</td>
          <td>${expiryHtml}</td>
          <td>
            <div class="ssh-actions">
              <a class="btn btn-primary btn-xs" href="${kernel.escapeHtml(sshUri)}" title="${kernel.escapeHtml(sshUri)}">SSH</a>
              <button class="btn btn-xs" type="button" data-copy-ssh title="${kernel.escapeHtml(sshCmd)}">Copy SSH</button>
              <button class="btn btn-xs" type="button" data-duplicate title="Duplicate host into a new record">Duplicate</button>
              <button class="btn btn-xs btn-danger" type="button" data-delete title="Delete host">&times;</button>
            </div>
          </td>
        `;

        const rowCheckbox = tr.querySelector('[data-select-host]');
        rowCheckbox.addEventListener('change', () => {
          if (rowCheckbox.checked) this._selectedHostIds.add(host.id);
          else this._selectedHostIds.delete(host.id);
          tr.classList.toggle('inv-row-selected', rowCheckbox.checked);
          this.updateBulkSelectionUi(rows);
        });

        tr.querySelector('[data-pwd-unlock]')?.addEventListener('click', () => {
          kernel.openVaultModal(() => this.renderTable());
        });
        tr.querySelector('[data-pwd-toggle]')?.addEventListener('click', () => {
          if (this._revealedHostIds.has(host.id)) this._revealedHostIds.delete(host.id);
          else this._revealedHostIds.add(host.id);
          this.renderTable();
        });
        tr.querySelector('[data-pwd-copy]')?.addEventListener('click', () => {
          try {
            const plain = storage.getHostPassword(host.id);
            kernel.copyText(plain, `Copied password for ${host.hostname}`);
          } catch (err) {
            kernel.openVaultModal(() => this.renderTable());
          }
        });

        tr.querySelectorAll('[data-filter-tag]').forEach((tagBtn) => {
          tagBtn.addEventListener('click', () => {
            const val = tagBtn.dataset.filterTag;
            this._filters.search = val;
            const searchEl = this._container.querySelector('#inv-search');
            if (searchEl) searchEl.value = val;
            this.renderTable();
          });
        });

        tr.querySelector('[data-copy-ssh]').addEventListener('click', () => {
          kernel.copyText(sshCmd, `Copied: ${sshCmd}`);
        });
        tr.querySelector('[data-duplicate]').addEventListener('click', () => {
          this.openHostModal(host, { isDuplicate: true });
        });
        tr.querySelector('[data-delete]').addEventListener('click', () => {
          if (confirm(`Delete host "${host.hostname}" (${host.ip})?`)) {
            this._selectedHostIds.delete(host.id);
            storage.deleteHost(host.id);
            kernel.toast('Host removed from inventory', 'info');
          }
        });

        // Clicking the row opens Edit Host (ignoring interactive controls & text selection)
        tr.addEventListener('click', (e) => {
          if (e.target.closest('button, a, input, label, .ssh-actions, .inv-select-cell')) return;
          const selectedText = window.getSelection ? String(window.getSelection()) : '';
          if (selectedText && selectedText.trim().length > 0) return;
          this.openHostModal(host);
        });

        tbody.appendChild(tr);
      }

      this.updateBulkSelectionUi(rows);
    },

    exportCsv() {
      const { kernel } = this._ctx;
      const rows = this.getFilteredHosts();
      const headers = ['Hostname', 'IP Address', 'SSH User', 'SSH Port', 'OS/Model', 'Environment', 'Tags', 'Expiry Date', 'Notes'];
      const lines = [
        headers.map(csvEscape).join(','),
        ...rows.map((h) => [
          h.hostname,
          h.ip,
          h.sshUser,
          h.sshPort,
          h.osModel,
          h.environment,
          Array.isArray(h.tags) ? h.tags.join('; ') : '',
          h.expiryDate,
          h.notes
        ].map(csvEscape).join(','))
      ];

      const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      a.href = url;
      a.download = `inventory_${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      kernel.toast(`Exported ${rows.length} host(s) to CSV`, 'success');
    },

    openAddEnvModal(onCreated = null) {
      const { kernel, storage } = this._ctx;
      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-field">
          <label for="env-new-name">Environment Name *</label>
          <input id="env-new-name" class="input" type="text" required placeholder="e.g., Staging, DR, DMZ, Lab">
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="env-new-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Add Environment</button>
        </div>
      `;
      form.querySelector('#env-new-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const raw = form.querySelector('#env-new-name').value.trim();
        if (!raw) return;
        try {
          const added = storage.addEnvironment(raw);
          kernel.closeModal();
          this.refreshEnvFilterOptions();
          kernel.toast(`Environment "${added}" added`, 'success');
          if (typeof onCreated === 'function') onCreated(added);
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Add Custom Environment', form);
    },

    openHostModal(existingHost = null, options = {}) {
      const { kernel, storage } = this._ctx;
      const defaults = storage.getSettings();
      const environments = storage.getEnvironments();
      const isDuplicate = Boolean(existingHost && options && options.isDuplicate === true);
      const isEdit = Boolean(existingHost && !isDuplicate);
      const initialHostname = isDuplicate
        ? `${existingHost.hostname}-copy`
        : (existingHost?.hostname || '');
      const existingTags = Array.isArray(existingHost?.tags) ? existingHost.tags.join(', ') : '';
      const vaultEnabled = storage.isVaultEnabled();
      const vaultUnlocked = storage.isVaultUnlocked();
      // Never auto-copy passwords when duplicating a host
      const existingPwd = (isEdit && vaultUnlocked && existingHost.hasPassword)
        ? storage.getHostPassword(existingHost.id)
        : '';

      let passwordFieldHtml;
      if (vaultEnabled && vaultUnlocked) {
        const pwdPlaceholder = isDuplicate
          ? 'Password is not copied — enter a new password or leave blank'
          : 'Leave blank to clear or keep unset';
        passwordFieldHtml = `
          <div style="display:flex;gap:6px">
            <input id="host-f-pwd" class="input mono" type="password" autocomplete="new-password" style="flex:1" value="${kernel.escapeHtml(existingPwd)}" placeholder="${kernel.escapeHtml(pwdPlaceholder)}">
            <button type="button" class="btn btn-secondary btn-sm" id="host-f-pwd-toggle">Show</button>
          </div>
        `;
      } else if (vaultEnabled && !vaultUnlocked) {
        const lockedHint = isDuplicate
          ? 'Vault is locked. Password is not copied — unlock to set a new password.'
          : `Vault is locked${isEdit && existingHost?.hasPassword ? ' (password saved)' : ''}. Unlock to view or edit password.`;
        passwordFieldHtml = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:var(--radius-md);background:var(--bg-inset);border:1px solid var(--border-default)">
            <span class="muted" style="font-size:12px">${kernel.escapeHtml(lockedHint)}</span>
            <button type="button" class="btn btn-xs btn-primary" id="host-f-unlock-vault">Unlock Vault</button>
          </div>
        `;
      } else {
        passwordFieldHtml = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:var(--radius-md);background:var(--bg-inset);border:1px solid var(--border-default)">
            <span class="muted" style="font-size:12px">Enable Master Password Vault to store encrypted host passwords.</span>
            <button type="button" class="btn btn-xs btn-primary" id="host-f-setup-vault">Setup Vault</button>
          </div>
        `;
      }

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field">
            <label for="host-f-name">Hostname *</label>
            <input id="host-f-name" class="input mono" type="text" required value="${kernel.escapeHtml(initialHostname)}" placeholder="prod-edge-01">
          </div>
          <div class="form-field">
            <label for="host-f-ip">IP Address / FQDN *</label>
            <input id="host-f-ip" class="input mono" type="text" required value="${kernel.escapeHtml(existingHost?.ip || '')}" placeholder="10.0.1.10">
          </div>
          <div class="form-field">
            <label for="host-f-user">SSH User *</label>
            <input id="host-f-user" class="input mono" type="text" required value="${kernel.escapeHtml(existingHost?.sshUser || defaults.defaultSshUser || 'root')}">
          </div>
          <div class="form-field">
            <label for="host-f-port">SSH Port *</label>
            <input id="host-f-port" class="input mono" type="number" min="1" max="65535" required value="${kernel.escapeHtml(existingHost?.sshPort || defaults.defaultSshPort || 22)}">
          </div>
          <div class="form-field">
            <label for="host-f-os">OS / Model</label>
            <input id="host-f-os" class="input" type="text" value="${kernel.escapeHtml(existingHost?.osModel || '')}" placeholder="Ubuntu 24.04 LTS / Dell R650">
          </div>
          <div class="form-field">
            <label for="host-f-env">Environment</label>
            <div style="display:flex;gap:6px">
              <select id="host-f-env" class="select" style="flex:1">
                ${environments.map((env) => `<option value="${kernel.escapeHtml(env)}" ${(existingHost?.environment || environments[0] || 'Prod') === env ? 'selected' : ''}>${kernel.escapeHtml(env)}</option>`).join('')}
              </select>
              <button type="button" class="btn btn-secondary btn-sm" id="host-f-add-env" title="Add new environment">+</button>
            </div>
          </div>
          <div class="form-field">
            <label for="host-f-tags">Tags (comma-separated)</label>
            <input id="host-f-tags" class="input mono" type="text" value="${kernel.escapeHtml(existingTags)}" placeholder="nginx, tls, edge">
          </div>
          <div class="form-field">
            <label for="host-f-expiry">Warranty / Cert Expiry Date</label>
            <input id="host-f-expiry" class="input mono" type="date" value="${kernel.escapeHtml(existingHost?.expiryDate || '')}">
          </div>
          <div class="form-field full">
            <label for="host-f-pwd">Host Password (Encrypted in Vault &bull; Never exported to CSV)</label>
            ${passwordFieldHtml}
          </div>
          <div class="form-field full">
            <label for="host-f-notes">Notes (stored &amp; exported, hidden from main table)</label>
            <textarea id="host-f-notes" class="textarea" rows="4" placeholder="Role, rack location, hardware contract, TLS cert notes...">${kernel.escapeHtml(existingHost?.notes || '')}</textarea>
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="host-f-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Host' : (isDuplicate ? 'Create Duplicate' : 'Add Host')}</button>
        </div>
      `;

      const pwdInput = form.querySelector('#host-f-pwd');
      const pwdToggle = form.querySelector('#host-f-pwd-toggle');
      if (pwdInput && pwdToggle) {
        pwdToggle.addEventListener('click', () => {
          const isHidden = pwdInput.type === 'password';
          pwdInput.type = isHidden ? 'text' : 'password';
          pwdToggle.textContent = isHidden ? 'Hide' : 'Show';
        });
      }

      form.querySelector('#host-f-unlock-vault')?.addEventListener('click', () => {
        kernel.openVaultModal(() => this.openHostModal(existingHost, options));
      });
      form.querySelector('#host-f-setup-vault')?.addEventListener('click', () => {
        kernel.openVaultModal(() => this.openHostModal(existingHost, options));
      });

      const envSelect = form.querySelector('#host-f-env');
      form.querySelector('#host-f-add-env').addEventListener('click', () => {
        const nextEnv = prompt('Enter new Environment name (e.g., Staging, DR, DMZ):');
        if (!nextEnv || !nextEnv.trim()) return;
        try {
          const added = storage.addEnvironment(nextEnv.trim());
          const updatedEnvs = storage.getEnvironments();
          envSelect.innerHTML = updatedEnvs
            .map((env) => `<option value="${kernel.escapeHtml(env)}" ${env === added ? 'selected' : ''}>${kernel.escapeHtml(env)}</option>`)
            .join('');
          this.refreshEnvFilterOptions();
          kernel.toast(`Environment "${added}" added`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });

      form.querySelector('#host-f-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const hostname = form.querySelector('#host-f-name').value.trim();
        const ip = form.querySelector('#host-f-ip').value.trim();
        if (!hostname || !ip) return;

        const baseRecord = isEdit ? { ...existingHost } : {};
        const saved = storage.saveHost({
          ...baseRecord,
          ...(isEdit ? {} : { hasPassword: false }),
          hostname,
          ip,
          sshUser: form.querySelector('#host-f-user').value.trim() || 'root',
          sshPort: Number(form.querySelector('#host-f-port').value) || 22,
          osModel: form.querySelector('#host-f-os').value.trim(),
          environment: envSelect.value,
          tags: form.querySelector('#host-f-tags').value,
          expiryDate: form.querySelector('#host-f-expiry').value,
          notes: form.querySelector('#host-f-notes').value.trim()
        });

        if (pwdInput && storage.isVaultUnlocked()) {
          if (isEdit || pwdInput.value.length > 0) {
            try {
              await storage.setHostPassword(saved.id, pwdInput.value);
            } catch (err) {
              kernel.toast(`Host saved, but password update failed: ${err.message}`, 'error', 4500);
              return;
            }
          }
        }

        kernel.closeModal();
        kernel.toast(isEdit ? 'Host updated' : (isDuplicate ? 'Host duplicated' : 'Host added'), 'success');
      });

      const modalTitle = isEdit
        ? `Edit Host: ${existingHost.hostname}`
        : (isDuplicate ? `Duplicate Host: ${existingHost.hostname}` : 'Add IT Asset / Host');
      kernel.openModal(modalTitle, form, { size: 'lg' });
    },

    openBulkEditModal() {
      const { kernel, storage } = this._ctx;
      this._pruneSelectedHosts();
      const targets = storage.getInventory().filter((h) => this._selectedHostIds.has(h.id));
      if (targets.length === 0) return;

      const defaults = storage.getSettings();
      const environments = storage.getEnvironments();

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="alert" style="margin-bottom:14px">
          Updating <strong>${targets.length}</strong> selected host(s).
          Check only the fields you want to change — unchecked fields stay untouched.
          <strong>Hostname</strong>, <strong>IP Address</strong>, and <strong>Password</strong> are excluded from bulk edit.
        </div>
        <div class="bulk-field-list">
          <div class="bulk-field-row" data-bulk-row="sshUser">
            <label class="bulk-field-toggle">
              <input type="checkbox" data-bulk-toggle="sshUser">
              <span>SSH User</span>
            </label>
            <div class="bulk-field-control">
              <input id="bulk-ssh-user" class="input mono" type="text" placeholder="${kernel.escapeHtml(defaults.defaultSshUser || 'root')}" disabled>
            </div>
          </div>

          <div class="bulk-field-row" data-bulk-row="sshPort">
            <label class="bulk-field-toggle">
              <input type="checkbox" data-bulk-toggle="sshPort">
              <span>SSH Port</span>
            </label>
            <div class="bulk-field-control">
              <input id="bulk-ssh-port" class="input mono" type="number" min="1" max="65535" placeholder="${kernel.escapeHtml(defaults.defaultSshPort || 22)}" disabled>
            </div>
          </div>

          <div class="bulk-field-row" data-bulk-row="osModel">
            <label class="bulk-field-toggle">
              <input type="checkbox" data-bulk-toggle="osModel">
              <span>OS / Model</span>
            </label>
            <div class="bulk-field-control">
              <input id="bulk-os-model" class="input" type="text" placeholder="Leave blank when checked to clear" disabled>
            </div>
          </div>

          <div class="bulk-field-row" data-bulk-row="environment">
            <label class="bulk-field-toggle">
              <input type="checkbox" data-bulk-toggle="environment">
              <span>Environment</span>
            </label>
            <div class="bulk-field-control">
              <select id="bulk-env" class="select" disabled>
                ${environments.map((env) => `<option value="${kernel.escapeHtml(env)}">${kernel.escapeHtml(env)}</option>`).join('')}
              </select>
            </div>
          </div>

          <div class="bulk-field-row" data-bulk-row="tags">
            <label class="bulk-field-toggle">
              <input type="checkbox" data-bulk-toggle="tags">
              <span>Tags</span>
            </label>
            <div class="bulk-field-control">
              <select id="bulk-tags-mode" class="select" style="width:140px;flex-shrink:0" disabled>
                <option value="add">Add tags</option>
                <option value="replace">Replace all</option>
                <option value="remove">Remove tags</option>
              </select>
              <input id="bulk-tags-val" class="input mono" type="text" placeholder="e.g., nginx, monitored" disabled>
            </div>
          </div>

          <div class="bulk-field-row" data-bulk-row="expiryDate">
            <label class="bulk-field-toggle">
              <input type="checkbox" data-bulk-toggle="expiryDate">
              <span>Expiry Date</span>
            </label>
            <div class="bulk-field-control">
              <input id="bulk-expiry" class="input mono" type="date" disabled>
            </div>
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="bulk-cancel-btn">Cancel</button>
          <button type="submit" class="btn btn-primary">Apply to ${targets.length} Host(s)</button>
        </div>
      `;

      form.querySelectorAll('[data-bulk-toggle]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const row = form.querySelector(`[data-bulk-row="${cb.dataset.bulkToggle}"]`);
          if (!row) return;
          row.classList.toggle('is-enabled', cb.checked);
          row.querySelectorAll('.bulk-field-control input, .bulk-field-control select').forEach((ctrl) => {
            ctrl.disabled = !cb.checked;
          });
          if (cb.checked) {
            const firstCtrl = row.querySelector('.bulk-field-control input, .bulk-field-control select');
            if (firstCtrl) firstCtrl.focus();
          }
        });
      });

      form.querySelector('#bulk-cancel-btn').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const isChecked = (key) => Boolean(form.querySelector(`[data-bulk-toggle="${key}"]`)?.checked);
        const applyUser = isChecked('sshUser');
        const applyPort = isChecked('sshPort');
        const applyOs = isChecked('osModel');
        const applyEnv = isChecked('environment');
        const applyTags = isChecked('tags');
        const applyExpiry = isChecked('expiryDate');

        if (!applyUser && !applyPort && !applyOs && !applyEnv && !applyTags && !applyExpiry) {
          kernel.toast('Select at least one field to update', 'warning');
          return;
        }

        const nextUser = form.querySelector('#bulk-ssh-user').value.trim();
        if (applyUser && !nextUser) {
          kernel.toast('SSH User cannot be empty', 'error');
          return;
        }

        const nextPortRaw = Number(form.querySelector('#bulk-ssh-port').value);
        if (applyPort && (!Number.isInteger(nextPortRaw) || nextPortRaw < 1 || nextPortRaw > 65535)) {
          kernel.toast('SSH Port must be an integer between 1 and 65535', 'error');
          return;
        }

        const nextOs = form.querySelector('#bulk-os-model').value.trim();
        const nextEnv = form.querySelector('#bulk-env').value;
        const tagsMode = form.querySelector('#bulk-tags-mode').value;
        const inputTags = form.querySelector('#bulk-tags-val').value
          .split(',')
          .map((t) => t.trim().replace(/^#/, ''))
          .filter(Boolean);
        const nextExpiry = form.querySelector('#bulk-expiry').value;

        this._isBulkUpdating = true;
        let updatedCount = 0;
        try {
          for (const host of targets) {
            const patch = {};
            if (applyUser) patch.sshUser = nextUser;
            if (applyPort) patch.sshPort = nextPortRaw;
            if (applyOs) patch.osModel = nextOs;
            if (applyEnv) patch.environment = nextEnv;
            if (applyExpiry) patch.expiryDate = nextExpiry;
            if (applyTags) {
              const currentTags = Array.isArray(host.tags) ? [...host.tags] : [];
              if (tagsMode === 'replace') {
                patch.tags = inputTags;
              } else if (tagsMode === 'add') {
                patch.tags = [...currentTags, ...inputTags];
              } else if (tagsMode === 'remove') {
                const removeSet = new Set(inputTags.map((t) => t.toLowerCase()));
                patch.tags = currentTags.filter((t) => !removeSet.has(String(t).toLowerCase()));
              }
            }
            storage.saveHost({ ...host, ...patch });
            updatedCount += 1;
          }
        } finally {
          this._isBulkUpdating = false;
        }

        this._selectedHostIds.clear();
        this.refreshEnvFilterOptions();
        this.renderTable();
        kernel.closeModal();
        kernel.toast(`Updated ${updatedCount} host(s)`, 'success');
      });

      kernel.openModal(`Bulk Edit ${targets.length} Host(s)`, form, { size: 'lg' });
    }
  });
})();
