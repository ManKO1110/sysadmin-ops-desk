(() => {
  'use strict';

  const MODULE_ID = 'dashboard';
  const KNOWN_ENV_CLASSES = new Set(['prod', 'uat', 'dev', 'infra']);

  function envClass(envName) {
    const key = String(envName || '').trim().toLowerCase();
    return KNOWN_ENV_CLASSES.has(key) ? `env-${key}` : 'env-custom';
  }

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

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Dashboard',
    order: 10,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9"/><rect x="14" y="3" width="7" height="5"/><rect x="14" y="12" width="7" height="9"/><rect x="3" y="16" width="7" height="5"/></svg>',

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;

      const rerenderIfActive = () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.render();
        }
      };

      ctx.onCleanup(ctx.bus.on('tasks:updated', rerenderIfActive));
      ctx.onCleanup(ctx.bus.on('inventory:updated', rerenderIfActive));
      ctx.onCleanup(ctx.bus.on('notes:updated', rerenderIfActive));
    },

    onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this.render();
    },

    async render() {
      const container = this._container;
      const { kernel, storage } = this._ctx;
      if (!container || !storage.isConnected()) return;

      const tasks = storage.getTasks();
      const inventory = storage.getInventory();
      const settings = storage.getSettings();
      const warningDays = Number(settings.expiryWarningDays) || 30;
      const notes = await storage.listNotes();

      const p1Urgent = tasks.filter((t) => t.priority === 'P1' && t.status !== 'done').length;
      const inProgress = tasks.filter((t) => t.status === 'in-progress').length;
      const doneCount = tasks.filter((t) => t.status === 'done').length;
      const todoCount = tasks.filter((t) => t.status === 'todo').length;

      const expiringHosts = inventory
        .map((h) => ({ host: h, days: daysUntil(h.expiryDate) }))
        .filter((item) => item.days !== null && item.days <= warningDays)
        .sort((a, b) => a.days - b.days);

      const envCounts = inventory.reduce((acc, h) => {
        const key = h.environment || 'Other';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {});

      const envSummary = storage.getEnvironments()
        .map((env) => `${kernel.escapeHtml(env)} ${envCounts[env] || 0}`)
        .join(' &bull; ');

      const quickHosts = [...inventory]
        .sort((a, b) => {
          const rank = { Prod: 0, Infra: 1, UAT: 2, Dev: 3 };
          return (rank[a.environment] ?? 9) - (rank[b.environment] ?? 9);
        })
        .slice(0, 6);

      const isEmptyWorkspace = tasks.length === 0 && inventory.length === 0 && notes.length === 0;

      container.innerHTML = `
        <div class="view-header">
          <div>
            <h1 class="view-title">Operations Overview</h1>
            <p class="view-subtitle">
              Workspace: <span class="mono">${kernel.escapeHtml(storage.getWorkspaceName())}</span>
              &bull; ${inventory.length} hosts &bull; ${tasks.length} tasks &bull; ${notes.length} notes
            </p>
          </div>
          <div class="toolbar">
            <button id="dash-new-task" class="btn btn-secondary btn-sm" type="button">+ New Task</button>
            <button id="dash-new-host" class="btn btn-secondary btn-sm" type="button">+ Add Host</button>
            <button id="dash-new-note" class="btn btn-primary btn-sm" type="button">+ New Note</button>
          </div>
        </div>

        ${isEmptyWorkspace ? `
          <div class="seed-banner">
            <div>
              <strong>Fresh Workspace Detected</strong>
              <div class="muted" style="font-size:12.5px">
                Populate sample hosts, tasks, and an Nginx TLS runbook into this local folder to test all workflows right away.
              </div>
            </div>
            <button id="dash-seed-btn" class="btn btn-primary btn-sm" type="button">Load Sample Ops Data</button>
          </div>
        ` : ''}

        <div class="kpi-grid">
          <div class="kpi-card" data-nav="tasks" data-priority="P1">
            <div class="kpi-label">P1 / Urgent Tasks</div>
            <div class="kpi-value" style="color: ${p1Urgent > 0 ? 'var(--accent-red)' : 'var(--text-primary)'}">${p1Urgent}</div>
            <div class="kpi-sub">${todoCount} open in Todo</div>
          </div>
          <div class="kpi-card" data-nav="tasks">
            <div class="kpi-label">In Progress</div>
            <div class="kpi-value" style="color: var(--accent-blue)">${inProgress}</div>
            <div class="kpi-sub">Active ops tasks</div>
          </div>
          <div class="kpi-card" data-nav="tasks">
            <div class="kpi-label">Done Tasks</div>
            <div class="kpi-value" style="color: var(--accent-green)">${doneCount}</div>
            <div class="kpi-sub">${tasks.length} total tracked</div>
          </div>
          <div class="kpi-card" data-nav="inventory" data-expiring="1">
            <div class="kpi-label">Inventory &amp; Expiring (&le;${warningDays}d)</div>
            <div class="kpi-value" style="color: ${expiringHosts.length > 0 ? 'var(--accent-amber)' : 'var(--text-primary)'}">${inventory.length} <span style="font-size:14px;font-weight:500;color:var(--accent-amber)">(${expiringHosts.length} alert${expiringHosts.length === 1 ? '' : 's'})</span></div>
            <div class="kpi-sub">${envSummary}</div>
          </div>
        </div>

        <div class="dashboard-grid">
          <section class="card">
            <div class="card-header">
              <h2 class="card-title">Expiring Warranty / Cert Alerts (&le; ${warningDays} days)</h2>
              <button class="btn btn-xs" type="button" data-nav-btn="inventory">View Inventory</button>
            </div>
            <div class="dash-list" id="dash-expiry-list">
              ${expiringHosts.length === 0 ? `
                <div class="muted" style="font-size:13px;padding:8px 0">
                  No host warranties or certificates expiring within ${warningDays} days.
                </div>
              ` : expiringHosts.map(({ host, days }) => {
                const statusLabel = days < 0
                  ? `EXPIRED (${Math.abs(days)}d ago)`
                  : days === 0
                    ? 'EXPIRES TODAY'
                    : `${days}d left`;
                const cls = days <= 7 ? 'expiry-expired' : 'expiry-soon';
                return `
                  <div class="dash-row">
                    <div class="dash-row-main">
                      <div class="dash-row-title">
                        <span class="mono">${kernel.escapeHtml(host.hostname)}</span>
                        <span class="tag ${envClass(host.environment)}">${kernel.escapeHtml(host.environment)}</span>
                      </div>
                      <div class="dash-row-meta">${kernel.escapeHtml(host.ip)} &bull; ${kernel.escapeHtml(host.expiryDate)} &bull; ${kernel.escapeHtml(host.notes || host.osModel || '')}</div>
                    </div>
                    <span class="mono ${cls}" style="font-size:12px;white-space:nowrap">${statusLabel}</span>
                  </div>
                `;
              }).join('')}
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <h2 class="card-title">Quick-Launch SSH Hosts</h2>
              <button class="btn btn-xs" type="button" data-nav-btn="inventory">All Hosts</button>
            </div>
            <div class="dash-list">
              ${quickHosts.length === 0 ? `
                <div class="muted" style="font-size:13px;padding:8px 0">
                  No hosts in inventory yet. Add a host to enable one-click SSH launch.
                </div>
              ` : quickHosts.map((host) => `
                <div class="dash-row">
                  <div class="dash-row-main">
                    <div class="dash-row-title">
                      <span class="mono">${kernel.escapeHtml(host.hostname)}</span>
                      <span class="tag ${envClass(host.environment)}">${kernel.escapeHtml(host.environment)}</span>
                    </div>
                    <div class="dash-row-meta">${kernel.escapeHtml(buildSshCommand(host))}</div>
                  </div>
                  <div class="ssh-actions">
                    <a class="btn btn-primary btn-xs" href="${kernel.escapeHtml(buildSshUri(host))}" title="Launch OS SSH handler">SSH</a>
                    <button class="btn btn-xs" type="button" data-copy-ssh="${kernel.escapeHtml(buildSshCommand(host))}" title="Copy SSH command">Copy</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </section>

          <section class="card" style="grid-column: 1 / -1">
            <div class="card-header">
              <h2 class="card-title">Recent Markdown Notes</h2>
              <button class="btn btn-xs" type="button" data-nav-btn="notes">Open Notes</button>
            </div>
            <div class="dash-list">
              ${notes.length === 0 ? `
                <div class="muted" style="font-size:13px;padding:8px 0">
                  No Markdown notes found in <code>notes/</code>. Create one to start documenting runbooks.
                </div>
              ` : notes.slice(0, 6).map((note) => `
                <div class="dash-row" style="cursor:pointer" data-open-note="${kernel.escapeHtml(note.filename)}">
                  <div class="dash-row-main">
                    <div class="dash-row-title mono">${kernel.escapeHtml(note.filename)}</div>
                    <div class="dash-row-meta">Modified ${new Date(note.lastModified).toLocaleString()} &bull; ${(note.size / 1024).toFixed(1)} KB</div>
                  </div>
                  <span class="btn btn-xs">Open</span>
                </div>
              `).join('')}
            </div>
          </section>
        </div>
      `;

      // Bind dashboard interactions
      container.querySelectorAll('.kpi-card[data-nav]').forEach((card) => {
        card.addEventListener('click', () => {
          const target = card.dataset.nav;
          const params = {};
          if (card.dataset.priority) params.priority = card.dataset.priority;
          if (card.dataset.expiring) params.expiringOnly = true;
          kernel.navigate(target, params);
        });
      });

      container.querySelectorAll('[data-nav-btn]').forEach((btn) => {
        btn.addEventListener('click', () => kernel.navigate(btn.dataset.navBtn));
      });

      container.querySelectorAll('[data-copy-ssh]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          kernel.copyText(btn.dataset.copySsh, `Copied: ${btn.dataset.copySsh}`);
        });
      });

      container.querySelectorAll('[data-open-note]').forEach((row) => {
        row.addEventListener('click', () => {
          kernel.navigate('notes', { filename: row.dataset.openNote });
        });
      });

      const seedBtn = container.querySelector('#dash-seed-btn');
      if (seedBtn) {
        seedBtn.addEventListener('click', async () => {
          seedBtn.disabled = true;
          seedBtn.textContent = 'Seeding...';
          try {
            await storage.seedSampleData();
            kernel.toast('Sample ops data loaded into workspace', 'success');
            this.render();
          } catch (err) {
            kernel.toast(`Seed failed: ${err.message}`, 'error');
            seedBtn.disabled = false;
            seedBtn.textContent = 'Load Sample Ops Data';
          }
        });
      }

      container.querySelector('#dash-new-task').addEventListener('click', () => {
        kernel.navigate('tasks', { openNewModal: true });
      });
      container.querySelector('#dash-new-host').addEventListener('click', () => {
        kernel.navigate('inventory', { openNewModal: true });
      });
      container.querySelector('#dash-new-note').addEventListener('click', () => {
        kernel.navigate('notes', { openNewModal: true });
      });
    }
  });
})();
