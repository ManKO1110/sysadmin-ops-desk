(() => {
  'use strict';

  const MODULE_ID = 'timeoff';
  const HOURS_PER_DAY = 8;

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function parseTimeToMinutes(hhmm) {
    const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
      return null;
    }
    return h * 60 + min;
  }

  /**
   * Compute elapsed hours between On Duty and Off Duty times.
   * Handles overnight shifts when Off Duty <= On Duty (+24h).
   */
  function computeDurationHours(startTime, endTime) {
    const startMins = parseTimeToMinutes(startTime);
    const endMins = parseTimeToMinutes(endTime);
    if (startMins === null || endMins === null) {
      return { rawHours: 0, overnight: false, valid: false };
    }
    let diff = endMins - startMins;
    let overnight = false;
    if (diff <= 0) {
      diff += 24 * 60;
      overnight = true;
    }
    return {
      rawHours: round2(diff / 60),
      overnight,
      valid: true
    };
  }

  /**
   * OT Time Earn auto meal-hour deduction rule:
   * If working time is under 8 hours (> 0 && < 8), deduct 1 hour by default;
   * if >= 8 hours, default deduction is 0 hours (always user-adjustable).
   */
  function defaultEarnMealHours(rawHours) {
    const h = Number(rawHours) || 0;
    return h > 0 && h < 8 ? 1 : 0;
  }

  function computeNetHours(rawHours, mealHours = 0) {
    const raw = Math.max(0, Number(rawHours) || 0);
    const meal = Math.max(0, Number(mealHours) || 0);
    return Math.max(0, round2(raw - meal));
  }

  function summarizeRecords(records) {
    let totalEarned = 0;
    let totalSpent = 0;
    const list = Array.isArray(records) ? records : [];
    for (const r of list) {
      if (!r) continue;
      const hrs = Math.max(0, Number(r.netHours) || 0);
      if (r.type === 'spend') totalSpent += hrs;
      else totalEarned += hrs;
    }
    totalEarned = round2(totalEarned);
    totalSpent = round2(totalSpent);
    const balance = round2(totalEarned - totalSpent);
    return {
      totalEarned,
      totalSpent,
      balance,
      earnedDays: round2(totalEarned / HOURS_PER_DAY),
      spentDays: round2(totalSpent / HOURS_PER_DAY),
      balanceDays: round2(balance / HOURS_PER_DAY),
      count: list.length
    };
  }

  function formatHours(h) {
    const n = round2(h);
    return Number.isInteger(n) ? `${n.toFixed(1)}h` : `${n.toFixed(2).replace(/0$/, '')}h`;
  }

  function formatDays(d) {
    const n = round2(d);
    return `${n.toFixed(2).replace(/\.?0+$/, '') || '0'}d`;
  }

  function csvCell(val) {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function todayIsoDate() {
    const d = new Date();
    const pad = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  window.TimeoffCalc = Object.freeze({
    HOURS_PER_DAY,
    computeDurationHours,
    defaultEarnMealHours,
    computeNetHours,
    summarizeRecords
  });

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Timeoff Record',
    order: 65,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this._filters = { search: '', type: 'ALL', month: 'ALL' };
      ctx.onCleanup(ctx.bus.on('timeoff:updated', () => {
        if (ctx.kernel.activeModuleId === MODULE_ID) this.renderBody();
      }));
    },

    onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      this.renderShell();
      this.renderBody();
    },

    onDeactivate() {},

    getBadge(ctx) {
      const records = ctx.storage.getTimeoffRecords();
      if (!records || records.length === 0) return null;
      const s = summarizeRecords(records);
      if (s.balance < 0) return { text: `${formatHours(s.balance)}`, variant: 'danger' };
      if (s.balance > 0) return { text: `${formatHours(s.balance)}`, variant: 'warning' };
      return null;
    },

    renderShell() {
      const { kernel } = this._ctx;
      this._container.innerHTML = `
        <div class="view-header view-header-compact">
          <div class="toolbar">
            <input id="to-search" class="input" style="width:210px" type="search" placeholder="Search date or notes..." value="${kernel.escapeHtml(this._filters.search)}">
            <select id="to-type-filter" class="select" style="width:130px">
              <option value="ALL">All Types</option>
              <option value="earn" ${this._filters.type === 'earn' ? 'selected' : ''}>OT Earned</option>
              <option value="spend" ${this._filters.type === 'spend' ? 'selected' : ''}>OT Spent</option>
            </select>
            <select id="to-month-filter" class="select" style="width:130px">
              <option value="ALL">All Months</option>
            </select>
            <button id="to-export-csv" class="btn btn-secondary btn-sm" type="button">Export CSV</button>
            <button id="to-add-spend" class="btn btn-secondary btn-sm" type="button">- Log Spend</button>
            <button id="to-add-earn" class="btn btn-primary btn-sm" type="button">+ Log OT Earn</button>
          </div>
        </div>

        <div id="to-kpi-grid" class="timeoff-kpi-grid"></div>
        <div id="to-table-container" class="table-wrap"></div>
      `;

      const searchEl = this._container.querySelector('#to-search');
      const typeEl = this._container.querySelector('#to-type-filter');
      const monthEl = this._container.querySelector('#to-month-filter');

      searchEl.addEventListener('input', () => {
        this._filters.search = searchEl.value;
        this.renderBody();
      });
      typeEl.addEventListener('change', () => {
        this._filters.type = typeEl.value;
        this.renderBody();
      });
      monthEl.addEventListener('change', () => {
        this._filters.month = monthEl.value;
        this.renderBody();
      });

      this._container.querySelector('#to-export-csv').addEventListener('click', () => this.exportCsv());
      this._container.querySelector('#to-add-earn').addEventListener('click', () => this.openRecordModal(null, 'earn'));
      this._container.querySelector('#to-add-spend').addEventListener('click', () => this.openRecordModal(null, 'spend'));
    },

    _getFilteredRecords(allRecords) {
      const q = (this._filters.search || '').trim().toLowerCase();
      return allRecords
        .filter((r) => {
          if (this._filters.type !== 'ALL' && r.type !== this._filters.type) return false;
          if (this._filters.month !== 'ALL' && !String(r.date || '').startsWith(this._filters.month)) return false;
          if (q) {
            const hay = `${r.date} ${r.type} ${r.startTime} ${r.endTime} ${r.notes}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        })
        .sort((a, b) => {
          const dCmp = String(b.date || '').localeCompare(String(a.date || ''));
          if (dCmp !== 0) return dCmp;
          return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        });
    },

    renderBody() {
      const { storage, kernel } = this._ctx;
      const allRecords = storage.getTimeoffRecords();
      const summary = summarizeRecords(allRecords);

      // Sync month filter dropdown options
      const monthEl = this._container.querySelector('#to-month-filter');
      if (monthEl) {
        const months = Array.from(new Set(allRecords.map((r) => String(r.date || '').slice(0, 7)).filter((m) => /^\d{4}-\d{2}$/.test(m))))
          .sort((a, b) => b.localeCompare(a));
        const curVal = this._filters.month;
        monthEl.innerHTML = `<option value="ALL">All Months</option>${months.map((m) => `<option value="${m}" ${curVal === m ? 'selected' : ''}>${m}</option>`).join('')}`;
        if (curVal !== 'ALL' && !months.includes(curVal)) {
          this._filters.month = 'ALL';
          monthEl.value = 'ALL';
        }
      }

      const filtered = this._getFilteredRecords(allRecords);
      const filteredSummary = summarizeRecords(filtered);
      const isFiltered = this._filters.type !== 'ALL' || this._filters.month !== 'ALL' || Boolean((this._filters.search || '').trim());

      // KPI Strip
      const kpiEl = this._container.querySelector('#to-kpi-grid');
      if (kpiEl) {
        const balClass = summary.balance < 0 ? 'kpi-danger' : 'kpi-accent';
        kpiEl.innerHTML = `
          <div class="card timeoff-kpi-card">
            <div class="timeoff-kpi-label">Total OT Earned</div>
            <div class="timeoff-kpi-val mono kpi-earn">+${formatHours(summary.totalEarned)}</div>
            <div class="timeoff-kpi-sub">${formatDays(summary.earnedDays)} (8h = 1 day)${isFiltered ? ` &bull; View: +${formatHours(filteredSummary.totalEarned)}` : ''}</div>
          </div>
          <div class="card timeoff-kpi-card">
            <div class="timeoff-kpi-label">Total OT Spent</div>
            <div class="timeoff-kpi-val mono kpi-spend">-${formatHours(summary.totalSpent)}</div>
            <div class="timeoff-kpi-sub">${formatDays(summary.spentDays)} duty off${isFiltered ? ` &bull; View: -${formatHours(filteredSummary.totalSpent)}` : ''}</div>
          </div>
          <div class="card timeoff-kpi-card ${balClass}">
            <div class="timeoff-kpi-label">Remaining OT Balance</div>
            <div class="timeoff-kpi-val mono">${summary.balance > 0 ? '+' : ''}${formatHours(summary.balance)}</div>
            <div class="timeoff-kpi-sub">${formatDays(summary.balanceDays)} available &bull; ${summary.count} record${summary.count === 1 ? '' : 's'}</div>
          </div>
        `;
      }

      // Records Table
      const tableWrap = this._container.querySelector('#to-table-container');
      if (!tableWrap) return;

      if (filtered.length === 0) {
        tableWrap.innerHTML = `
          <div class="empty-state" style="padding:36px 20px">
            <div style="font-weight:600;margin-bottom:6px">${allRecords.length === 0 ? 'No Timeoff / OT Records Yet' : 'No Matching Records'}</div>
            <div class="muted" style="font-size:12.5px;margin-bottom:14px">
              ${allRecords.length === 0
                ? 'Log OT working hours (auto -1h meal deduction when < 8h, adjustable) or log duty-off time spent.'
                : 'Adjust your search or month/type filter to view records.'}
            </div>
            ${allRecords.length === 0 ? '<button type="button" class="btn btn-primary btn-sm" id="to-empty-add">+ Log First OT Record</button>' : ''}
          </div>
        `;
        const emptyBtn = tableWrap.querySelector('#to-empty-add');
        if (emptyBtn) emptyBtn.addEventListener('click', () => this.openRecordModal(null, 'earn'));
        return;
      }

      tableWrap.innerHTML = `
        <table class="data-table timeoff-table">
          <thead>
            <tr>
              <th style="width:118px">Date</th>
              <th style="width:112px">Type</th>
              <th style="width:140px">On / Off Duty</th>
              <th style="width:88px">Raw Hrs</th>
              <th style="width:92px">Meal Adj</th>
              <th style="width:110px">Net Hours</th>
              <th>Notes / Reason</th>
              <th style="width:84px;text-align:right">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((r) => {
              const isSpend = r.type === 'spend';
              const badgeCls = isSpend ? 'to-pill-spend' : 'to-pill-earn';
              const badgeLabel = isSpend ? 'OT Spend' : 'OT Earn';
              const timeText = r.startTime && r.endTime ? `${kernel.escapeHtml(r.startTime)} – ${kernel.escapeHtml(r.endTime)}` : '<span class="muted">Manual</span>';
              const netSign = isSpend ? '-' : '+';
              const netCls = isSpend ? 'kpi-spend' : 'kpi-earn';
              return `
                <tr class="inv-row-clickable" data-to-id="${kernel.escapeHtml(r.id)}" title="Click row to edit">
                  <td class="mono">${kernel.escapeHtml(r.date)}</td>
                  <td><span class="to-type-pill ${badgeCls}"><span class="to-dot"></span>${badgeLabel}</span></td>
                  <td class="mono">${timeText}</td>
                  <td class="mono">${formatHours(r.rawHours)}</td>
                  <td class="mono">${r.mealHours > 0 ? `-${formatHours(r.mealHours)}` : '<span class="muted">0h</span>'}</td>
                  <td class="mono ${netCls}" style="font-weight:700">${netSign}${formatHours(r.netHours)}</td>
                  <td>${kernel.escapeHtml(r.notes || '—')}</td>
                  <td style="text-align:right">
                    <button type="button" class="btn btn-xs btn-danger" data-to-del="${kernel.escapeHtml(r.id)}">Del</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;

      tableWrap.querySelectorAll('tbody tr[data-to-id]').forEach((tr) => {
        tr.addEventListener('click', (e) => {
          if (e.target.closest('button, a, input, select')) return;
          const selText = window.getSelection ? window.getSelection().toString() : '';
          if (selText) return;
          const rec = storage.getTimeoffRecords().find((r) => r.id === tr.dataset.toId);
          if (rec) this.openRecordModal(rec, rec.type);
        });
      });

      tableWrap.querySelectorAll('[data-to-del]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const recId = btn.dataset.toDel;
          const rec = storage.getTimeoffRecords().find((r) => r.id === recId);
          if (!rec) return;
          this.confirmDeleteRecord(rec);
        });
      });
    },

    confirmDeleteRecord(rec) {
      const { kernel, storage } = this._ctx;
      const box = document.createElement('div');
      box.innerHTML = `
        <p style="margin:0 0 14px;font-size:13.5px">
          Delete <strong>${rec.type === 'spend' ? 'OT Spend' : 'OT Earn'}</strong> record on
          <span class="mono">${kernel.escapeHtml(rec.date)}</span>
          (<span class="mono">${rec.type === 'spend' ? '-' : '+'}${formatHours(rec.netHours)}</span>)?
        </p>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="to-del-cancel">Cancel</button>
          <button type="button" class="btn btn-danger" id="to-del-confirm">Delete</button>
        </div>
      `;
      box.querySelector('#to-del-cancel').addEventListener('click', () => kernel.closeModal());
      box.querySelector('#to-del-confirm').addEventListener('click', () => {
        storage.deleteTimeoffRecord(rec.id);
        kernel.closeModal();
        kernel.toast('Timeoff record deleted', 'info');
      });
      kernel.openModal('Delete Timeoff Record', box);
    },

    openRecordModal(existing = null, defaultType = 'earn') {
      const { kernel, storage } = this._ctx;
      const isEdit = Boolean(existing);
      const initType = existing ? existing.type : (defaultType === 'spend' ? 'spend' : 'earn');
      const initDate = existing ? existing.date : todayIsoDate();
      const initStart = existing ? existing.startTime : (initType === 'earn' ? '09:00' : '');
      const initEnd = existing ? existing.endTime : (initType === 'earn' ? '15:00' : '');
      const initRaw = existing ? existing.rawHours : (initType === 'earn' ? 6 : 4);
      const initMeal = existing ? existing.mealHours : (initType === 'earn' ? defaultEarnMealHours(initRaw) : 0);
      const initNotes = existing ? existing.notes : '';

      let mealTouched = isEdit;

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field">
            <label for="to-f-type">Record Type</label>
            <select id="to-f-type" class="select">
              <option value="earn" ${initType === 'earn' ? 'selected' : ''}>OT Time Earn (+)</option>
              <option value="spend" ${initType === 'spend' ? 'selected' : ''}>OT Time Spend / Duty Off (-)</option>
            </select>
          </div>
          <div class="form-field">
            <label for="to-f-date">Date</label>
            <input id="to-f-date" class="input mono" type="date" required value="${kernel.escapeHtml(initDate)}">
          </div>

          <div class="form-field">
            <label for="to-f-start">On Duty / Start Time</label>
            <input id="to-f-start" class="input mono" type="time" value="${kernel.escapeHtml(initStart)}">
          </div>
          <div class="form-field">
            <label for="to-f-end">Off Duty / End Time</label>
            <input id="to-f-end" class="input mono" type="time" value="${kernel.escapeHtml(initEnd)}">
          </div>

          <div class="form-field">
            <label for="to-f-raw">Total Hours (Auto from times, or manual)</label>
            <div style="display:flex;gap:6px;align-items:center">
              <input id="to-f-raw" class="input mono" type="number" step="0.25" min="0" max="24" required value="${initRaw}" style="flex:1">
              <button type="button" class="btn btn-xs" data-quick-hrs="4" title="Half Day (4h)">4h</button>
              <button type="button" class="btn btn-xs" data-quick-hrs="8" title="Full Day (8h)">8h</button>
            </div>
          </div>
          <div class="form-field">
            <label for="to-f-meal">Meal Hour Deduction (Adjust)</label>
            <div style="display:flex;gap:6px;align-items:center">
              <input id="to-f-meal" class="input mono" type="number" step="0.25" min="0" max="8" value="${initMeal}" style="flex:1">
              <button type="button" class="btn btn-xs" data-quick-meal="0">0h</button>
              <button type="button" class="btn btn-xs" data-quick-meal="0.5">0.5h</button>
              <button type="button" class="btn btn-xs" data-quick-meal="1">1h</button>
              <button type="button" class="btn btn-xs" id="to-meal-auto" title="Apply formula: < 8h => -1h, >= 8h => 0h">Auto</button>
            </div>
          </div>

          <div class="form-field full">
            <div id="to-calc-preview" class="timeoff-calc-banner"></div>
          </div>

          <div class="form-field full">
            <label for="to-f-notes">Notes / Reason</label>
            <input id="to-f-notes" class="input" type="text" placeholder="e.g., Weekend server patching, Afternoon comp off..." value="${kernel.escapeHtml(initNotes)}">
          </div>
        </div>
        <div class="form-actions" style="justify-content:space-between">
          <div>
            ${isEdit ? '<button type="button" class="btn btn-danger" id="to-modal-del">Delete</button>' : ''}
          </div>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn btn-secondary" id="to-modal-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Save Record'}</button>
          </div>
        </div>
      `;

      const typeEl = form.querySelector('#to-f-type');
      const startEl = form.querySelector('#to-f-start');
      const endEl = form.querySelector('#to-f-end');
      const rawEl = form.querySelector('#to-f-raw');
      const mealEl = form.querySelector('#to-f-meal');
      const previewEl = form.querySelector('#to-calc-preview');

      const updatePreview = (overnightHint = false) => {
        const type = typeEl.value;
        const raw = Math.max(0, Number(rawEl.value) || 0);
        const meal = Math.max(0, Number(mealEl.value) || 0);
        const net = computeNetHours(raw, meal);
        const days = round2(net / HOURS_PER_DAY);
        if (type === 'earn') {
          const ruleText = raw > 0 && raw < 8 ? 'Formula (< 8h → -1h meal)' : 'Formula (≥ 8h → 0h meal)';
          previewEl.innerHTML = `
            <div>
              <strong>OT Earned Preview:</strong>
              <span class="mono">${formatHours(raw)}${overnightHint ? ' (next day)' : ''} − ${formatHours(meal)} meal = <span class="kpi-earn">+${formatHours(net)}</span> (${formatDays(days)})</span>
            </div>
            <div class="muted" style="font-size:11.5px;margin-top:2px">${ruleText} &bull; You can override Meal Hour above anytime.</div>
          `;
        } else {
          previewEl.innerHTML = `
            <div>
              <strong>Duty Off Spend Preview:</strong>
              <span class="mono">${formatHours(raw)}${overnightHint ? ' (next day)' : ''}${meal > 0 ? ` − ${formatHours(meal)} meal` : ''} = <span class="kpi-spend">-${formatHours(net)}</span> (${formatDays(days)})</span>
            </div>
            <div class="muted" style="font-size:11.5px;margin-top:2px">Deducted from your Remaining OT Balance (8h = 1 day).</div>
          `;
        }
      };

      const recomputeFromTimes = () => {
        const dur = computeDurationHours(startEl.value, endEl.value);
        if (dur.valid) {
          rawEl.value = String(dur.rawHours);
          if (typeEl.value === 'earn' && !mealTouched) {
            mealEl.value = String(defaultEarnMealHours(dur.rawHours));
          }
          updatePreview(dur.overnight);
        } else {
          updatePreview(false);
        }
      };

      startEl.addEventListener('input', recomputeFromTimes);
      endEl.addEventListener('input', recomputeFromTimes);
      rawEl.addEventListener('input', () => {
        const raw = Math.max(0, Number(rawEl.value) || 0);
        if (typeEl.value === 'earn' && !mealTouched) {
          mealEl.value = String(defaultEarnMealHours(raw));
        }
        updatePreview(false);
      });
      mealEl.addEventListener('input', () => {
        mealTouched = true;
        updatePreview(false);
      });
      typeEl.addEventListener('change', () => {
        mealTouched = false;
        const raw = Math.max(0, Number(rawEl.value) || 0);
        if (typeEl.value === 'earn') {
          mealEl.value = String(defaultEarnMealHours(raw));
        } else {
          mealEl.value = '0';
        }
        updatePreview(false);
      });

      form.querySelectorAll('[data-quick-hrs]').forEach((btn) => {
        btn.addEventListener('click', () => {
          startEl.value = '';
          endEl.value = '';
          const h = Number(btn.dataset.quickHrs);
          rawEl.value = String(h);
          if (typeEl.value === 'earn' && !mealTouched) {
            mealEl.value = String(defaultEarnMealHours(h));
          }
          updatePreview(false);
        });
      });

      form.querySelectorAll('[data-quick-meal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          mealTouched = true;
          mealEl.value = btn.dataset.quickMeal;
          updatePreview(false);
        });
      });

      form.querySelector('#to-meal-auto').addEventListener('click', () => {
        mealTouched = false;
        const raw = Math.max(0, Number(rawEl.value) || 0);
        mealEl.value = typeEl.value === 'earn' ? String(defaultEarnMealHours(raw)) : '0';
        updatePreview(false);
      });

      form.querySelector('#to-modal-cancel').addEventListener('click', () => kernel.closeModal());
      const delBtn = form.querySelector('#to-modal-del');
      if (delBtn && existing) {
        delBtn.addEventListener('click', () => {
          kernel.closeModal();
          this.confirmDeleteRecord(existing);
        });
      }

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const type = typeEl.value === 'spend' ? 'spend' : 'earn';
        const date = form.querySelector('#to-f-date').value || todayIsoDate();
        const startTime = startEl.value.trim();
        const endTime = endEl.value.trim();
        const rawHours = round2(Math.max(0, Number(rawEl.value) || 0));
        const mealHours = round2(Math.max(0, Number(mealEl.value) || 0));
        const netHours = computeNetHours(rawHours, mealHours);
        const notes = form.querySelector('#to-f-notes').value.trim();

        if (rawHours <= 0) {
          kernel.toast('Total hours must be greater than 0', 'warning');
          return;
        }

        storage.saveTimeoffRecord({
          ...(existing || {}),
          type,
          date,
          startTime,
          endTime,
          rawHours,
          mealHours,
          netHours,
          notes
        });
        kernel.closeModal();
        kernel.toast(
          isEdit
            ? 'Timeoff record updated'
            : `Logged ${type === 'spend' ? `-${formatHours(netHours)} OT Spend` : `+${formatHours(netHours)} OT Earn`}`,
          'success'
        );
      });

      updatePreview(false);
      kernel.openModal(
        isEdit ? 'Edit Timeoff Record' : (initType === 'spend' ? 'Log OT Time Spend (Duty Off)' : 'Log OT Time Earn'),
        form,
        { size: 'lg' }
      );
      setTimeout(() => form.querySelector('#to-f-date')?.focus(), 40);
    },

    exportCsv() {
      const { storage, kernel } = this._ctx;
      const records = this._getFilteredRecords(storage.getTimeoffRecords());
      if (records.length === 0) {
        kernel.toast('No timeoff records to export', 'warning');
        return;
      }
      const header = ['Date', 'Type', 'On Duty', 'Off Duty', 'Raw Hours', 'Meal Adjustment', 'Net Hours', 'Signed Hours', 'Notes'];
      const lines = [header.map(csvCell).join(',')];
      for (const r of records) {
        const signed = r.type === 'spend' ? -Math.abs(r.netHours) : Math.abs(r.netHours);
        lines.push([
          r.date,
          r.type === 'spend' ? 'Spend' : 'Earn',
          r.startTime,
          r.endTime,
          r.rawHours,
          r.mealHours,
          r.netHours,
          signed,
          r.notes
        ].map(csvCell).join(','));
      }
      const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `timeoff-record-${todayIsoDate()}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      kernel.toast(`Exported ${records.length} timeoff record${records.length === 1 ? '' : 's'} to CSV`, 'success');
    }
  });
})();
