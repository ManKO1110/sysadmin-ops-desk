(() => {
  'use strict';

  const MODULE_ID = 'tasks';
  const COLUMNS = [
    { id: 'todo', label: 'Todo' },
    { id: 'in-progress', label: 'In Progress' },
    { id: 'done', label: 'Done' }
  ];
  const PRIORITIES = ['P1', 'P2', 'P3', 'P4'];

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Tasks Kanban',
    order: 20,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="10" rx="1"/><rect x="17" y="4" width="4" height="13" rx="1"/></svg>',

    getBadge(ctx) {
      if (!ctx.storage || !ctx.storage.isConnected()) return null;
      const p1Count = ctx.storage.getTasks().filter((t) => t.priority === 'P1' && t.status !== 'done').length;
      if (p1Count > 0) {
        return { text: `P1:${p1Count}`, variant: 'danger' };
      }
      return null;
    },

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._filters = { search: '', priority: 'ALL' };
      this._draggedTaskId = null;

      ctx.onCleanup(ctx.bus.on('tasks:updated', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.renderBoard();
        }
      }));
    },

    onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      if (ctx.params && ctx.params.priority) {
        this._filters.priority = ctx.params.priority;
      }
      this.renderShell();
      this.renderBoard();
      if (ctx.params && ctx.params.editTaskId) {
        const target = ctx.storage.getTasks().find((t) => t.id === ctx.params.editTaskId);
        if (target) {
          this.openTaskModal(target);
        }
      } else if (ctx.params && ctx.params.openNewModal) {
        this.openTaskModal(null, { defaultDueDate: ctx.params.defaultDueDate || '' });
      }
    },

    renderShell() {
      const { kernel } = this._ctx;
      this._container.innerHTML = `
        <div class="view-header view-header-compact">
          <div class="toolbar">
            <input id="tasks-search" class="input" style="width:210px" type="search" placeholder="Filter title or hostname..." value="${kernel.escapeHtml(this._filters.search)}">
            <select id="tasks-priority-filter" class="select" style="width:130px">
              <option value="ALL">All Priorities</option>
              ${PRIORITIES.map((p) => `<option value="${p}" ${this._filters.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
            <button id="tasks-add-btn" class="btn btn-primary btn-sm" type="button">+ New Task</button>
          </div>
        </div>
        <div id="kanban-board" class="kanban-board"></div>
      `;

      const searchEl = this._container.querySelector('#tasks-search');
      const prioEl = this._container.querySelector('#tasks-priority-filter');
      const addBtn = this._container.querySelector('#tasks-add-btn');

      searchEl.addEventListener('input', () => {
        this._filters.search = searchEl.value;
        this.renderBoard();
      });

      prioEl.addEventListener('change', () => {
        this._filters.priority = prioEl.value;
        this.renderBoard();
      });

      addBtn.addEventListener('click', () => this.openTaskModal());
    },

    renderBoard() {
      const { kernel, storage } = this._ctx;
      const board = this._container.querySelector('#kanban-board');
      if (!board) return;

      const q = this._filters.search.trim().toLowerCase();
      const prioFilter = this._filters.priority;
      const todayIso = new Date().toISOString().slice(0, 10);

      const tasks = storage.getTasks().filter((t) => {
        if (prioFilter !== 'ALL' && t.priority !== prioFilter) return false;
        if (q) {
          const hay = `${t.title} ${t.description} ${t.hostname}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      // Sort by priority (P1 -> P4) then dueDate
      const prioRank = { P1: 1, P2: 2, P3: 3, P4: 4 };
      tasks.sort((a, b) => (prioRank[a.priority] || 9) - (prioRank[b.priority] || 9));

      board.innerHTML = '';

      for (const col of COLUMNS) {
        const colTasks = tasks.filter((t) => (t.status || 'todo') === col.id);
        const colEl = document.createElement('div');
        colEl.className = 'kanban-col';
        colEl.dataset.status = col.id;

        colEl.innerHTML = `
          <div class="kanban-col-header">
            <span>${kernel.escapeHtml(col.label)}</span>
            <span class="kanban-count">${colTasks.length}</span>
          </div>
          <div class="kanban-cards"></div>
        `;

        const cardsWrap = colEl.querySelector('.kanban-cards');

        // Drag & drop target wiring
        colEl.addEventListener('dragover', (e) => {
          e.preventDefault();
          colEl.classList.add('drag-over');
        });
        colEl.addEventListener('dragleave', () => {
          colEl.classList.remove('drag-over');
        });
        colEl.addEventListener('drop', (e) => {
          e.preventDefault();
          colEl.classList.remove('drag-over');
          const taskId = e.dataTransfer.getData('text/plain') || this._draggedTaskId;
          if (!taskId) return;
          const existing = storage.getTasks().find((t) => t.id === taskId);
          if (existing && existing.status !== col.id) {
            storage.saveTask({ ...existing, status: col.id });
          }
        });

        if (colTasks.length === 0) {
          cardsWrap.innerHTML = `<div class="muted" style="font-size:12px;padding:12px;text-align:center">No tasks</div>`;
        } else {
          for (const task of colTasks) {
            const card = this._buildTaskCard(task, col.id, todayIso);
            cardsWrap.appendChild(card);
          }
        }

        board.appendChild(colEl);
      }
    },

    _buildTaskCard(task, currentStatus, todayIso) {
      const { kernel, storage } = this._ctx;
      const card = document.createElement('article');
      card.className = 'task-card';
      card.draggable = true;

      card.addEventListener('dragstart', (e) => {
        this._draggedTaskId = task.id;
        e.dataTransfer.setData('text/plain', task.id);
        e.dataTransfer.effectAllowed = 'move';
      });
      card.addEventListener('dragend', () => {
        this._draggedTaskId = null;
      });

      const colIndex = COLUMNS.findIndex((c) => c.id === currentStatus);
      const prevCol = colIndex > 0 ? COLUMNS[colIndex - 1] : null;
      const nextCol = colIndex < COLUMNS.length - 1 ? COLUMNS[colIndex + 1] : null;
      const isOverdue = Boolean(task.dueDate && task.dueDate < todayIso && currentStatus !== 'done');
      const prioCls = `tag-${(task.priority || 'P3').toLowerCase()}`;

      card.innerHTML = `
        <div class="task-card-top">
          <span class="tag ${prioCls}">${kernel.escapeHtml(task.priority || 'P3')}</span>
          ${task.dueDate ? `<span class="task-due ${isOverdue ? 'overdue' : ''}">${isOverdue ? 'OVERDUE ' : ''}${kernel.escapeHtml(task.dueDate)}</span>` : ''}
        </div>
        <div class="task-title">${kernel.escapeHtml(task.title)}</div>
        ${task.description ? `<div class="task-desc">${kernel.escapeHtml(task.description)}</div>` : ''}
        ${task.hostname ? `
          <div class="task-meta">
            <button type="button" class="tag tag-host" data-jump-host="${kernel.escapeHtml(task.hostname)}" title="View host in Inventory">
              @${kernel.escapeHtml(task.hostname)}
            </button>
          </div>
        ` : ''}
        <div class="task-actions">
          <div class="task-move-btns">
            ${prevCol ? `<button class="btn btn-xs" type="button" data-move="${prevCol.id}" title="Move to ${prevCol.label}">&larr; ${prevCol.label}</button>` : ''}
            ${nextCol ? `<button class="btn btn-xs" type="button" data-move="${nextCol.id}" title="Move to ${nextCol.label}">${nextCol.label} &rarr;</button>` : ''}
          </div>
          <div class="task-edit-btns">
            <button class="btn btn-xs" type="button" data-edit>Edit</button>
            <button class="btn btn-xs btn-danger" type="button" data-delete>&times;</button>
          </div>
        </div>
      `;

      const hostTag = card.querySelector('[data-jump-host]');
      if (hostTag) {
        hostTag.addEventListener('click', () => {
          kernel.navigate('inventory', { search: hostTag.dataset.jumpHost });
        });
      }

      card.querySelectorAll('[data-move]').forEach((btn) => {
        btn.addEventListener('click', () => {
          storage.saveTask({ ...task, status: btn.dataset.move });
        });
      });

      card.querySelector('[data-edit]').addEventListener('click', () => {
        this.openTaskModal(task);
      });

      card.querySelector('[data-delete]').addEventListener('click', () => {
        if (confirm(`Delete task "${task.title}"?`)) {
          storage.deleteTask(task.id);
          kernel.toast('Task deleted', 'info');
        }
      });

      return card;
    },

    openTaskModal(existingTask = null, options = {}) {
      const { kernel, storage } = this._ctx;
      const isEdit = Boolean(existingTask);
      const hosts = storage.getInventory();
      const initialDueDate = existingTask?.dueDate || (options && options.defaultDueDate) || '';

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field full">
            <label for="task-f-title">Title *</label>
            <input id="task-f-title" class="input" type="text" required value="${kernel.escapeHtml(existingTask?.title || '')}" placeholder="e.g., Rotate TLS cert on prod-edge-01">
          </div>
          <div class="form-field">
            <label for="task-f-priority">Priority</label>
            <select id="task-f-priority" class="select">
              ${PRIORITIES.map((p) => `<option value="${p}" ${(existingTask?.priority || 'P2') === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label for="task-f-status">Column</label>
            <select id="task-f-status" class="select">
              ${COLUMNS.map((c) => `<option value="${c.id}" ${(existingTask?.status || 'todo') === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label for="task-f-host">Linked Hostname</label>
            <input id="task-f-host" class="input mono" list="inventory-hostnames-list" type="text" value="${kernel.escapeHtml(existingTask?.hostname || '')}" placeholder="prod-edge-01">
            <datalist id="inventory-hostnames-list">
              ${hosts.map((h) => `<option value="${kernel.escapeHtml(h.hostname)}">`).join('')}
            </datalist>
          </div>
          <div class="form-field">
            <label for="task-f-due">Due Date</label>
            <input id="task-f-due" class="input mono" type="date" value="${kernel.escapeHtml(initialDueDate)}">
          </div>
          <div class="form-field full">
            <label for="task-f-desc">Notes / Runbook Steps</label>
            <textarea id="task-f-desc" class="textarea" rows="6" placeholder="Commands, ticket reference, rollback plan...">${kernel.escapeHtml(existingTask?.description || '')}</textarea>
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="task-f-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Create Task'}</button>
        </div>
      `;

      form.querySelector('#task-f-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const title = form.querySelector('#task-f-title').value.trim();
        if (!title) return;
        storage.saveTask({
          ...(existingTask || {}),
          title,
          priority: form.querySelector('#task-f-priority').value,
          status: form.querySelector('#task-f-status').value,
          hostname: form.querySelector('#task-f-host').value.trim(),
          dueDate: form.querySelector('#task-f-due').value,
          description: form.querySelector('#task-f-desc').value.trim()
        });
        kernel.closeModal();
        kernel.toast(isEdit ? 'Task updated' : 'Task created', 'success');
      });

      kernel.openModal(isEdit ? 'Edit Task' : 'New Operations Task', form, { size: 'lg' });
    }
  });
})();
