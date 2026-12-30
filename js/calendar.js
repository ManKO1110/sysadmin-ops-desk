(() => {
  'use strict';

  const MODULE_ID = 'calendar';
  const HK_1823_URL = 'https://www.1823.gov.hk/tc/hong-kong-public-holidays-ical';

  // Official Hong Kong General Holidays (GovHK / 1823.gov.hk gazette, 2025–2027)
  const HK_PUBLIC_HOLIDAYS_2025_2027 = [
    // 2025 (17 days)
    { date: '2025-01-01', title: '一月一日' },
    { date: '2025-01-29', title: '農曆年初一' },
    { date: '2025-01-30', title: '農曆年初二' },
    { date: '2025-01-31', title: '農曆年初三' },
    { date: '2025-04-04', title: '清明節' },
    { date: '2025-04-18', title: '耶穌受難節' },
    { date: '2025-04-19', title: '耶穌受難節翌日' },
    { date: '2025-04-21', title: '復活節星期一' },
    { date: '2025-05-01', title: '勞動節' },
    { date: '2025-05-05', title: '佛誕' },
    { date: '2025-05-31', title: '端午節' },
    { date: '2025-07-01', title: '香港特別行政區成立紀念日' },
    { date: '2025-10-01', title: '國慶日' },
    { date: '2025-10-07', title: '中秋節翌日' },
    { date: '2025-10-29', title: '重陽節' },
    { date: '2025-12-25', title: '聖誕節' },
    { date: '2025-12-26', title: '聖誕節後第一個周日' },
    // 2026 (17 days)
    { date: '2026-01-01', title: '一月一日' },
    { date: '2026-02-17', title: '農曆年初一' },
    { date: '2026-02-18', title: '農曆年初二' },
    { date: '2026-02-19', title: '農曆年初三' },
    { date: '2026-04-03', title: '耶穌受難節' },
    { date: '2026-04-04', title: '耶穌受難節翌日' },
    { date: '2026-04-06', title: '清明節翌日' },
    { date: '2026-04-07', title: '復活節星期一翌日' },
    { date: '2026-05-01', title: '勞動節' },
    { date: '2026-05-25', title: '佛誕翌日' },
    { date: '2026-06-19', title: '端午節' },
    { date: '2026-07-01', title: '香港特別行政區成立紀念日' },
    { date: '2026-09-26', title: '中秋節翌日' },
    { date: '2026-10-01', title: '國慶日' },
    { date: '2026-10-19', title: '重陽節翌日' },
    { date: '2026-12-25', title: '聖誕節' },
    { date: '2026-12-26', title: '聖誕節後第一個周日' },
    // 2027 (17 days)
    { date: '2027-01-01', title: '一月一日' },
    { date: '2027-02-06', title: '農曆年初一' },
    { date: '2027-02-08', title: '農曆年初三' },
    { date: '2027-02-09', title: '農曆年初四' },
    { date: '2027-03-26', title: '耶穌受難節' },
    { date: '2027-03-27', title: '耶穌受難節翌日' },
    { date: '2027-03-29', title: '復活節星期一' },
    { date: '2027-04-05', title: '清明節' },
    { date: '2027-05-01', title: '勞動節' },
    { date: '2027-05-13', title: '佛誕' },
    { date: '2027-06-09', title: '端午節' },
    { date: '2027-07-01', title: '香港特別行政區成立紀念日' },
    { date: '2027-09-16', title: '中秋節翌日' },
    { date: '2027-10-01', title: '國慶日' },
    { date: '2027-10-08', title: '重陽節' },
    { date: '2027-12-25', title: '聖誕節' },
    { date: '2027-12-27', title: '聖誕節後第一個周日' }
  ].map((h) => ({ ...h, source: 'hk-1823' }));

  const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const MONTH_SHORT = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ];
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const WEEKDAYS_MINI = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatIsoDate(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function parseIsoDate(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number.isNaN(d.getTime())) return null;
    return d;
  }

  function addDaysIso(iso, deltaDays) {
    const d = parseIsoDate(iso);
    if (!d) return iso;
    d.setDate(d.getDate() + deltaDays);
    return formatIsoDate(d);
  }

  function unescapeIcsText(raw) {
    return String(raw || '')
      .replace(/\\n|\\N/g, ' ')
      .replace(/\\,/g, ',')
      .replace(/\\;/g, ';')
      .replace(/\\\\/g, '\\')
      .trim();
  }

  function parseIcsDateValue(val) {
    const clean = String(val || '').trim();
    // Matches YYYYMMDD or YYYYMMDDTHHMMSS(Z)
    const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i);
    if (!m) return null;
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    const isDateOnly = !m[4];
    return { iso, isDateOnly };
  }

  /**
   * RFC-5545 compliant iCalendar (.ics) parser for VEVENT entries.
   * Supports folded lines (CRLF + space/tab), DTSTART/DTEND VALUE=DATE and
   * datetime stamps, multi-day date spans, and escaped SUMMARY text.
   */
  function parseIcsText(icsText, sourceName = 'ics') {
    const unfolded = String(icsText || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n[ \t]/g, '');

    const lines = unfolded.split('\n');
    const results = [];
    const seen = new Set();
    let inEvent = false;
    let current = null;

    const flushEvent = () => {
      if (!current || !current.start || !current.summary) return;
      const startIso = current.start.iso;
      const title = current.summary;
      const src = String(sourceName || 'ics').trim() || 'ics';

      // Expand multi-day all-day events (DTEND is exclusive in RFC-5545)
      let spanDays = 1;
      if (current.start.isDateOnly && current.end && current.end.isDateOnly) {
        const dStart = parseIsoDate(startIso);
        const dEnd = parseIsoDate(current.end.iso);
        if (dStart && dEnd) {
          const diff = Math.round((dEnd.getTime() - dStart.getTime()) / (1000 * 60 * 60 * 24));
          if (diff > 1) {
            spanDays = Math.min(diff, 60);
          }
        }
      }

      for (let i = 0; i < spanDays; i++) {
        const date = i === 0 ? startIso : addDaysIso(startIso, i);
        const key = `${date}|${title}|${src}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({ date, title, source: src });
        }
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.toUpperCase() === 'BEGIN:VEVENT') {
        inEvent = true;
        current = { start: null, end: null, summary: '' };
        continue;
      }
      if (line.toUpperCase() === 'END:VEVENT') {
        if (inEvent) flushEvent();
        inEvent = false;
        current = null;
        continue;
      }
      if (!inEvent || !current) continue;

      const colonIdx = line.indexOf(':');
      if (colonIdx <= 0) continue;
      const propPart = line.slice(0, colonIdx).toUpperCase();
      const valPart = line.slice(colonIdx + 1);
      const propName = propPart.split(';')[0];

      if (propName === 'DTSTART') {
        current.start = parseIcsDateValue(valPart);
      } else if (propName === 'DTEND') {
        current.end = parseIcsDateValue(valPart);
      } else if (propName === 'SUMMARY') {
        current.summary = unescapeIcsText(valPart);
      }
    }

    results.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
    return results;
  }

  function getMonthGridCells(year, month) {
    const todayIso = formatIsoDate(new Date());
    const firstOfMonth = new Date(year, month, 1);
    const startWeekday = firstOfMonth.getDay(); // 0=Sun..6=Sat
    const startDate = new Date(year, month, 1 - startWeekday);
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
      const dateStr = formatIsoDate(d);
      cells.push({
        dateStr,
        day: d.getDate(),
        month: d.getMonth(),
        year: d.getFullYear(),
        inMonth: d.getMonth() === month && d.getFullYear() === year,
        isToday: dateStr === todayIso,
        isWeekend: d.getDay() === 0 || d.getDay() === 6
      });
    }
    return cells;
  }

  window.CalendarUtils = {
    HK_PUBLIC_HOLIDAYS_2025_2027,
    HK_1823_URL,
    parseIcsText,
    getMonthGridCells,
    formatIsoDate
  };

  window.AppKernel.registerModule({
    id: MODULE_ID,
    title: 'Calendar',
    order: 25,
    icon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',

    getBadge(ctx) {
      if (!ctx.storage || !ctx.storage.isConnected()) return null;
      const todayIso = formatIsoDate(new Date());
      const dueToday = ctx.storage.getTasks().filter((t) => t.dueDate === todayIso && t.status !== 'done').length;
      if (dueToday > 0) {
        return { text: `Today:${dueToday}`, variant: 'warning' };
      }
      return null;
    },

    mount(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      const now = new Date();
      this._viewYear = now.getFullYear();
      this._viewMonth = now.getMonth();
      this._miniYear = now.getFullYear();
      this._miniMonth = now.getMonth();
      this._selectedDate = formatIsoDate(now);

      const rerenderIfActive = () => {
        if (ctx.kernel.activeModuleId === MODULE_ID && ctx.storage.isConnected()) {
          this.renderAll();
        }
      };

      ctx.onCleanup(ctx.bus.on('tasks:updated', rerenderIfActive));
      ctx.onCleanup(ctx.bus.on('inventory:updated', rerenderIfActive));
      ctx.onCleanup(ctx.bus.on('calendar:updated', rerenderIfActive));
    },

    onActivate(container, ctx) {
      this._container = container;
      this._ctx = ctx;
      if (ctx.params && typeof ctx.params.date === 'string') {
        const parsed = parseIsoDate(ctx.params.date);
        if (parsed) {
          this._selectedDate = formatIsoDate(parsed);
          this._viewYear = parsed.getFullYear();
          this._viewMonth = parsed.getMonth();
          this._miniYear = parsed.getFullYear();
          this._miniMonth = parsed.getMonth();
        }
      }
      this.renderShell();
      this.renderAll();
    },

    renderShell() {
      const { storage } = this._ctx;
      const calData = storage.getCalendarData();

      this._container.innerHTML = `
        <div class="view-header view-header-compact cal-header">
          <div class="cal-nav-group">
            <button id="cal-prev-btn" class="btn btn-secondary btn-sm" type="button" title="Previous Month">&lsaquo;</button>
            <button id="cal-today-btn" class="btn btn-secondary btn-sm" type="button">Today</button>
            <button id="cal-next-btn" class="btn btn-secondary btn-sm" type="button" title="Next Month">&rsaquo;</button>
            <h2 id="cal-month-title" class="cal-month-title"></h2>
          </div>
          <div class="toolbar">
            <label class="btn btn-secondary btn-sm cal-toggle-pill" title="Show built-in Hong Kong Public Holidays (GovHK 1823, 2025–2027)">
              <input id="cal-hk-toggle" type="checkbox" ${calData.showHkHolidays ? 'checked' : ''}>
              <span>HK Holidays (1823)</span>
            </label>
            <label class="btn btn-secondary btn-sm cal-toggle-pill" title="Show IT Inventory Warranty / Cert Expiry Dates">
              <input id="cal-exp-toggle" type="checkbox" ${calData.showInventoryExpiry ? 'checked' : ''}>
              <span>Host Expiry</span>
            </label>
            <button id="cal-import-ics-btn" class="btn btn-secondary btn-sm" type="button" title="Import .ics file (e.g. from 1823.gov.hk HK Public Holidays iCal)">Import .ics</button>
            <input id="cal-ics-file-input" type="file" accept=".ics,text/calendar" class="hidden">
            <button id="cal-clear-ics-btn" class="btn btn-secondary btn-sm hidden" type="button" title="Clear imported .ics events"></button>
            <button id="cal-new-task-btn" class="btn btn-primary btn-sm" type="button">+ New Task</button>
          </div>
        </div>
        <div class="calendar-layout">
          <aside class="calendar-sidebar">
            <div id="cal-day-panel" class="calendar-day-panel"></div>
            <div class="calendar-mini-wrap">
              <div class="cal-mini-header">
                <button id="cal-mini-prev" class="btn btn-xs" type="button" title="Previous Month">&lsaquo;</button>
                <button id="cal-mini-title" class="cal-mini-title-btn" type="button" title="Jump to current month"></button>
                <button id="cal-mini-next" class="btn btn-xs" type="button" title="Next Month">&rsaquo;</button>
              </div>
              <div class="cal-mini-weekdays">
                ${WEEKDAYS_MINI.map((w, idx) => `<span class="${idx === 0 ? 'is-sun' : ''}">${w}</span>`).join('')}
              </div>
              <div id="cal-mini-grid" class="cal-mini-grid"></div>
              <div class="cal-mini-footer">
                <a class="cal-ical-link" href="${HK_1823_URL}" target="_blank" rel="noopener noreferrer" title="Download latest HK Public Holidays .ics from 1823.gov.hk">1823.gov.hk iCal &#8599;</a>
              </div>
            </div>
          </aside>
          <section class="calendar-main">
            <div class="cal-weekdays-row">
              ${WEEKDAYS.map((w, idx) => `<div class="cal-weekday ${idx === 0 ? 'is-sun' : ''}">${w}</div>`).join('')}
            </div>
            <div id="cal-grid" class="calendar-grid"></div>
          </section>
        </div>
      `;

      this._container.querySelector('#cal-prev-btn').addEventListener('click', () => this.shiftMonth(-1));
      this._container.querySelector('#cal-next-btn').addEventListener('click', () => this.shiftMonth(1));
      this._container.querySelector('#cal-today-btn').addEventListener('click', () => this.goToToday());

      this._container.querySelector('#cal-mini-prev').addEventListener('click', () => this.shiftMiniMonth(-1));
      this._container.querySelector('#cal-mini-next').addEventListener('click', () => this.shiftMiniMonth(1));
      this._container.querySelector('#cal-mini-title').addEventListener('click', () => {
        this._miniYear = this._viewYear;
        this._miniMonth = this._viewMonth;
        this.renderMiniCalendar();
      });

      this._container.querySelector('#cal-hk-toggle').addEventListener('change', (e) => {
        storage.updateCalendarSettings({ showHkHolidays: e.target.checked });
      });

      this._container.querySelector('#cal-exp-toggle').addEventListener('change', (e) => {
        storage.updateCalendarSettings({ showInventoryExpiry: e.target.checked });
      });

      const fileInput = this._container.querySelector('#cal-ics-file-input');
      this._container.querySelector('#cal-import-ics-btn').addEventListener('click', () => {
        fileInput.value = '';
        fileInput.click();
      });
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        await this.importIcsFile(file);
      });

      this._container.querySelector('#cal-clear-ics-btn').addEventListener('click', () => {
        const count = (storage.getCalendarData().importedEvents || []).length;
        if (count === 0) return;
        if (confirm(`Remove all ${count} imported .ics calendar event(s)? Built-in HK Holidays will remain available.`)) {
          storage.clearImportedCalendarEvents();
          this._ctx.kernel.toast('Cleared imported .ics events', 'info');
        }
      });

      this._container.querySelector('#cal-new-task-btn').addEventListener('click', () => {
        this.createTaskOnDate(this._selectedDate);
      });
    },

    async importIcsFile(file) {
      const { kernel, storage } = this._ctx;
      try {
        const text = await file.text();
        const sourceLabel = file.name.replace(/\.ics$/i, '').slice(0, 32) || 'ics';
        const parsed = parseIcsText(text, sourceLabel);
        if (parsed.length === 0) {
          kernel.toast('No VEVENT entries found in the selected .ics file.', 'warning', 4000);
          return;
        }
        const res = storage.saveImportedCalendarEvents(parsed, { replaceSource: sourceLabel });
        kernel.toast(`Imported ${parsed.length} event(s) from "${file.name}" (${res.total} total stored)`, 'success', 4000);
      } catch (err) {
        kernel.toast(`Failed to import .ics: ${err.message}`, 'error', 4500);
      }
    },

    shiftMonth(delta) {
      const d = new Date(this._viewYear, this._viewMonth + delta, 1);
      this._viewYear = d.getFullYear();
      this._viewMonth = d.getMonth();
      this._miniYear = this._viewYear;
      this._miniMonth = this._viewMonth;
      this.renderAll();
    },

    shiftMiniMonth(delta) {
      const d = new Date(this._miniYear, this._miniMonth + delta, 1);
      this._miniYear = d.getFullYear();
      this._miniMonth = d.getMonth();
      this.renderMiniCalendar();
    },

    goToToday() {
      const now = new Date();
      this._viewYear = now.getFullYear();
      this._viewMonth = now.getMonth();
      this._miniYear = now.getFullYear();
      this._miniMonth = now.getMonth();
      this._selectedDate = formatIsoDate(now);
      this.renderAll();
    },

    selectDate(dateStr, syncMainMonth = false) {
      const parsed = parseIsoDate(dateStr);
      if (!parsed) return;
      this._selectedDate = dateStr;
      if (syncMainMonth) {
        this._viewYear = parsed.getFullYear();
        this._viewMonth = parsed.getMonth();
        this._miniYear = parsed.getFullYear();
        this._miniMonth = parsed.getMonth();
      }
      this.renderAll();
    },

    jumpToTask(taskId) {
      this._ctx.kernel.navigate('tasks', { editTaskId: taskId });
    },

    createTaskOnDate(dateStr) {
      this._ctx.kernel.navigate('tasks', {
        openNewModal: true,
        defaultDueDate: dateStr
      });
    },

    _buildEventIndex() {
      const { storage } = this._ctx;
      const calData = storage.getCalendarData();
      const byDate = new Map();

      const ensureBucket = (dateStr) => {
        if (!byDate.has(dateStr)) {
          byDate.set(dateStr, { holidays: [], tasks: [], expiries: [] });
        }
        return byDate.get(dateStr);
      };

      // 1. Built-in HK Public Holidays (1823)
      if (calData.showHkHolidays) {
        for (const h of HK_PUBLIC_HOLIDAYS_2025_2027) {
          ensureBucket(h.date).holidays.push(h);
        }
      }

      // 2. Imported .ics events (dedup against built-in on exact date+title)
      const imported = Array.isArray(calData.importedEvents) ? calData.importedEvents : [];
      for (const ev of imported) {
        const bucket = ensureBucket(ev.date);
        const dup = bucket.holidays.some((h) => h.title === ev.title);
        if (!dup) {
          bucket.holidays.push(ev);
        }
      }

      // 3. Tasks with dueDate
      const prioRank = { P1: 1, P2: 2, P3: 3, P4: 4 };
      const tasks = storage.getTasks().filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(String(t.dueDate || '')));
      tasks.sort((a, b) => (prioRank[a.priority] || 9) - (prioRank[b.priority] || 9));
      for (const t of tasks) {
        ensureBucket(t.dueDate).tasks.push(t);
      }

      // 4. IT Inventory expiry dates
      if (calData.showInventoryExpiry) {
        const hosts = storage.getInventory().filter((h) => /^\d{4}-\d{2}-\d{2}$/.test(String(h.expiryDate || '')));
        for (const h of hosts) {
          ensureBucket(h.expiryDate).expiries.push(h);
        }
      }

      return byDate;
    },

    renderAll() {
      this._eventIndex = this._buildEventIndex();
      this.renderHeaderState();
      this.renderMainGrid();
      this.renderDayPanel();
      this.renderMiniCalendar();
    },

    renderHeaderState() {
      const { storage } = this._ctx;
      const calData = storage.getCalendarData();
      const titleEl = this._container?.querySelector('#cal-month-title');
      if (titleEl) {
        titleEl.textContent = `${MONTH_NAMES[this._viewMonth]} ${this._viewYear}`;
      }
      const hkToggle = this._container?.querySelector('#cal-hk-toggle');
      if (hkToggle) hkToggle.checked = Boolean(calData.showHkHolidays);
      const expToggle = this._container?.querySelector('#cal-exp-toggle');
      if (expToggle) expToggle.checked = Boolean(calData.showInventoryExpiry);

      const clearBtn = this._container?.querySelector('#cal-clear-ics-btn');
      const impCount = Array.isArray(calData.importedEvents) ? calData.importedEvents.length : 0;
      if (clearBtn) {
        if (impCount > 0) {
          clearBtn.textContent = `Clear .ics (${impCount})`;
          clearBtn.classList.remove('hidden');
        } else {
          clearBtn.classList.add('hidden');
        }
      }
    },

    renderMainGrid() {
      const { kernel } = this._ctx;
      const grid = this._container?.querySelector('#cal-grid');
      if (!grid) return;

      const cells = getMonthGridCells(this._viewYear, this._viewMonth);
      const index = this._eventIndex || new Map();

      grid.innerHTML = '';
      for (const cell of cells) {
        const bucket = index.get(cell.dateStr) || { holidays: [], tasks: [], expiries: [] };
        const hasHoliday = bucket.holidays.length > 0;
        const isSelected = cell.dateStr === this._selectedDate;

        const cellEl = document.createElement('div');
        cellEl.className = [
          'cal-cell',
          cell.inMonth ? '' : 'is-outside',
          cell.isToday ? 'is-today' : '',
          isSelected ? 'is-selected' : '',
          cell.isWeekend ? 'is-weekend' : '',
          hasHoliday ? 'has-holiday' : ''
        ].filter(Boolean).join(' ');
        cellEl.dataset.date = cell.dateStr;

        // Top row: day number + quick "+" button
        const topHtml = `
          <div class="cal-cell-top">
            <span class="cal-day-num ${cell.isToday ? 'today-badge' : ''}">${cell.day}</span>
            <button type="button" class="cal-quick-add" data-add-date="${cell.dateStr}" title="Create task due on ${cell.dateStr}">+</button>
          </div>
        `;

        // Build chips (limit visible to 3 + "+N more" so rows stay crisp)
        const items = [];
        for (const h of bucket.holidays) {
          items.push({ kind: 'holiday', item: h });
        }
        for (const t of bucket.tasks) {
          items.push({ kind: 'task', item: t });
        }
        for (const exp of bucket.expiries) {
          items.push({ kind: 'expiry', item: exp });
        }

        const MAX_CHIPS = 3;
        const visible = items.slice(0, MAX_CHIPS);
        const hiddenCount = items.length - visible.length;

        const chipsHtml = visible.map(({ kind, item }) => {
          if (kind === 'holiday') {
            return `<div class="cal-chip cal-chip-holiday" title="${kernel.escapeHtml(item.title)} (${kernel.escapeHtml(item.source)})">${kernel.escapeHtml(item.title)}</div>`;
          }
          if (kind === 'task') {
            const prioCls = `prio-${String(item.priority || 'P3').toLowerCase()}`;
            const doneCls = item.status === 'done' ? 'is-done' : '';
            return `<button type="button" class="cal-chip cal-chip-task ${prioCls} ${doneCls}" data-jump-task="${kernel.escapeHtml(item.id)}" title="Click to open task in Kanban: ${kernel.escapeHtml(item.title)}"><span class="cal-chip-prio">${kernel.escapeHtml(item.priority || 'P3')}</span> ${kernel.escapeHtml(item.title)}</button>`;
          }
          return `<button type="button" class="cal-chip cal-chip-expiry" data-jump-host="${kernel.escapeHtml(item.hostname)}" title="Inventory expiry: ${kernel.escapeHtml(item.hostname)}">Exp: ${kernel.escapeHtml(item.hostname)}</button>`;
        }).join('');

        const moreHtml = hiddenCount > 0
          ? `<div class="cal-chip-more">+${hiddenCount} more</div>`
          : '';

        cellEl.innerHTML = `${topHtml}<div class="cal-cell-chips">${chipsHtml}${moreHtml}</div>`;

        cellEl.querySelector('[data-add-date]').addEventListener('click', (e) => {
          e.stopPropagation();
          this.createTaskOnDate(cell.dateStr);
        });

        cellEl.querySelectorAll('[data-jump-task]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.jumpToTask(btn.dataset.jumpTask);
          });
        });

        cellEl.querySelectorAll('[data-jump-host]').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            kernel.navigate('inventory', { search: btn.dataset.jumpHost });
          });
        });

        cellEl.addEventListener('click', () => {
          this.selectDate(cell.dateStr, !cell.inMonth);
        });

        cellEl.addEventListener('dblclick', () => {
          this.createTaskOnDate(cell.dateStr);
        });

        grid.appendChild(cellEl);
      }
    },

    renderDayPanel() {
      const { kernel } = this._ctx;
      const panel = this._container?.querySelector('#cal-day-panel');
      if (!panel) return;

      const dateStr = this._selectedDate;
      const parsed = parseIsoDate(dateStr);
      const weekdayLabel = parsed ? WEEKDAYS[parsed.getDay()] : '';
      const bucket = (this._eventIndex && this._eventIndex.get(dateStr)) || { holidays: [], tasks: [], expiries: [] };

      const totalItems = bucket.holidays.length + bucket.tasks.length + bucket.expiries.length;

      panel.innerHTML = `
        <div class="cal-day-header">
          <div>
            <div class="cal-day-weekday">${kernel.escapeHtml(weekdayLabel)}</div>
            <div class="cal-day-date mono">${kernel.escapeHtml(dateStr)}</div>
          </div>
          <button id="cal-day-add-task" class="btn btn-xs btn-primary" type="button" title="Add task due on ${kernel.escapeHtml(dateStr)}">+ Task</button>
        </div>
        <div class="cal-day-list" id="cal-day-list"></div>
      `;

      panel.querySelector('#cal-day-add-task').addEventListener('click', () => {
        this.createTaskOnDate(dateStr);
      });

      const listEl = panel.querySelector('#cal-day-list');
      if (totalItems === 0) {
        listEl.innerHTML = `<div class="cal-day-empty muted">No tasks or holidays on this date. Click <strong>+ Task</strong> to schedule one.</div>`;
        return;
      }

      if (bucket.holidays.length > 0) {
        for (const h of bucket.holidays) {
          const item = document.createElement('div');
          item.className = 'cal-detail-item cal-detail-holiday';
          const badgeLabel = h.source === 'hk-1823' ? 'HK 1823' : h.source;
          item.innerHTML = `
            <span class="cal-detail-badge holiday">${kernel.escapeHtml(badgeLabel)}</span>
            <span class="cal-detail-title">${kernel.escapeHtml(h.title)}</span>
          `;
          listEl.appendChild(item);
        }
      }

      if (bucket.tasks.length > 0) {
        for (const t of bucket.tasks) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = `cal-detail-item cal-detail-task ${t.status === 'done' ? 'is-done' : ''}`;
          item.title = 'Click to jump to Tasks Kanban';
          const prioCls = `tag-${String(t.priority || 'P3').toLowerCase()}`;
          item.innerHTML = `
            <div class="cal-detail-task-top">
              <span class="tag ${prioCls}">${kernel.escapeHtml(t.priority || 'P3')}</span>
              <span class="cal-detail-status">${kernel.escapeHtml(t.status || 'todo')}</span>
            </div>
            <div class="cal-detail-title">${kernel.escapeHtml(t.title)}</div>
            ${t.hostname ? `<div class="cal-detail-sub mono">@${kernel.escapeHtml(t.hostname)}</div>` : ''}
          `;
          item.addEventListener('click', () => this.jumpToTask(t.id));
          listEl.appendChild(item);
        }
      }

      if (bucket.expiries.length > 0) {
        for (const h of bucket.expiries) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'cal-detail-item cal-detail-expiry';
          item.title = 'Click to view host in IT Inventory';
          item.innerHTML = `
            <span class="cal-detail-badge expiry">Expiry</span>
            <span class="cal-detail-title mono">${kernel.escapeHtml(h.hostname)}</span>
          `;
          item.addEventListener('click', () => kernel.navigate('inventory', { search: h.hostname }));
          listEl.appendChild(item);
        }
      }
    },

    renderMiniCalendar() {
      const titleBtn = this._container?.querySelector('#cal-mini-title');
      const grid = this._container?.querySelector('#cal-mini-grid');
      if (!titleBtn || !grid) return;

      titleBtn.textContent = `${MONTH_SHORT[this._miniMonth]} ${this._miniYear}`;
      const cells = getMonthGridCells(this._miniYear, this._miniMonth);
      const index = this._eventIndex || new Map();

      grid.innerHTML = '';
      for (const cell of cells) {
        const bucket = index.get(cell.dateStr);
        const hasHoliday = Boolean(bucket && bucket.holidays.length > 0);
        const hasTask = Boolean(bucket && (bucket.tasks.length > 0 || bucket.expiries.length > 0));
        const isSelected = cell.dateStr === this._selectedDate;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = [
          'cal-mini-day',
          cell.inMonth ? '' : 'is-outside',
          cell.isToday ? 'is-today' : '',
          isSelected ? 'is-selected' : '',
          hasHoliday ? 'has-holiday' : ''
        ].filter(Boolean).join(' ');
        btn.dataset.miniDate = cell.dateStr;
        btn.title = cell.dateStr;

        btn.innerHTML = `
          <span>${cell.day}</span>
          ${(hasHoliday || hasTask) ? `<span class="cal-mini-dots">${hasHoliday ? '<i class="dot-holiday"></i>' : ''}${hasTask ? '<i class="dot-task"></i>' : ''}</span>` : ''}
        `;

        btn.addEventListener('click', () => {
          this.selectDate(cell.dateStr, true);
        });

        grid.appendChild(btn);
      }
    }
  });
})();
