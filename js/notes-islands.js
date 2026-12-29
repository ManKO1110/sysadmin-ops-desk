(() => {
  'use strict';

  const CODE_LANGS = [
    'bash', 'yaml', 'nginx', 'json', 'sql', 'python',
    'powershell', 'dockerfile', 'javascript', 'markdown', 'text'
  ];

  function escapeHtml(str) {
    return window.NotesSchema ? window.NotesSchema.escapeHtml(str) : String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function autoResizeTextarea(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 44)}px`;
  }

  function isIslandOrHr(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName.toLowerCase();
    return tag === 'hr' || node.classList.contains('note-island');
  }

  function isGuardianEl(node) {
    return Boolean(node && node.nodeType === 1 && node.getAttribute('data-guardian') === 'true');
  }

  function createGuardianParagraph() {
    const p = document.createElement('p');
    p.className = 'note-guardian';
    p.setAttribute('data-guardian', 'true');
    p.innerHTML = '<br>';
    return p;
  }

  /**
   * Ensure synthetic guardian paragraphs exist before a leading island, after a trailing island,
   * and between adjacent islands—while stripping data-guardian if a user typed text into one.
   */
  function ensureIslandGuardians(editorRoot) {
    if (!editorRoot) return;

    // Promote any guardian that now holds user content into a real paragraph
    for (const child of Array.from(editorRoot.children)) {
      if (isGuardianEl(child) && (child.textContent || '').trim().length > 0) {
        child.removeAttribute('data-guardian');
        child.classList.remove('note-guardian');
      }
    }

    if (editorRoot.children.length === 0) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      editorRoot.appendChild(p);
      return;
    }

    // Leading island guard
    if (isIslandOrHr(editorRoot.firstElementChild)) {
      editorRoot.insertBefore(createGuardianParagraph(), editorRoot.firstElementChild);
    }

    // Between adjacent islands
    let cur = editorRoot.firstElementChild;
    while (cur && cur.nextElementSibling) {
      const next = cur.nextElementSibling;
      if (isIslandOrHr(cur) && isIslandOrHr(next)) {
        editorRoot.insertBefore(createGuardianParagraph(), next);
      }
      cur = next;
    }

    // Trailing island guard
    if (isIslandOrHr(editorRoot.lastElementChild)) {
      editorRoot.appendChild(createGuardianParagraph());
    }

    // Remove duplicate consecutive synthetic guardians
    let node = editorRoot.firstElementChild;
    while (node && node.nextElementSibling) {
      const next = node.nextElementSibling;
      if (isGuardianEl(node) && isGuardianEl(next)) {
        next.remove();
        continue;
      }
      node = next;
    }
  }

  /**
   * Build or hydrate an isolated syntax-highlighted Code Block island.
   */
  function hydrateCodeIsland(box, callbacks = {}) {
    const lang = (box.getAttribute('data-lang') || 'bash').trim() || 'bash';
    const initialCode = box.getAttribute('data-code') || '';

    box.className = 'note-island note-code-island';
    box.setAttribute('contenteditable', 'false');
    box.setAttribute('data-lang', lang);
    box.setAttribute('data-code', initialCode);
    box.dataset.hydrated = 'true';
    box.innerHTML = '';

    const wrapper = document.createElement('div');
    wrapper.className = 'code-block-wrapper';

    const header = document.createElement('div');
    header.className = 'code-block-header';

    const langSelect = document.createElement('select');
    langSelect.className = 'code-lang-select';
    const opts = CODE_LANGS.includes(lang) ? CODE_LANGS : [lang, ...CODE_LANGS];
    langSelect.innerHTML = opts
      .map((l) => `<option value="${escapeHtml(l)}" ${l === lang ? 'selected' : ''}>${escapeHtml(l)}</option>`)
      .join('');

    const rightBtns = document.createElement('div');
    rightBtns.className = 'note-island-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-xs';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const raw = box.getAttribute('data-code') || '';
      const ok = callbacks.copyText
        ? await callbacks.copyText(raw, 'Code block copied')
        : false;
      if (ok) {
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-xs';
    delBtn.title = 'Remove code block';
    delBtn.textContent = '×';
    delBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (callbacks.onRemoveIsland) callbacks.onRemoveIsland(box);
      else box.remove();
    });

    rightBtns.appendChild(copyBtn);
    rightBtns.appendChild(delBtn);
    header.appendChild(langSelect);
    header.appendChild(rightBtns);

    const preview = document.createElement('pre');
    preview.className = 'code-block-preview';
    preview.dataset.placeholder = '// Click to enter commands or configuration snippet...';
    const codeEl = document.createElement('code');
    codeEl.className = 'syntax-code';
    preview.appendChild(codeEl);

    const updatePreview = () => {
      const raw = box.getAttribute('data-code') || '';
      const curLang = box.getAttribute('data-lang') || 'bash';
      if (raw) {
        preview.classList.remove('is-empty');
        codeEl.innerHTML = window.SyntaxHighlighter
          ? window.SyntaxHighlighter.highlight(raw, curLang)
          : escapeHtml(raw);
      } else {
        preview.classList.add('is-empty');
        codeEl.innerHTML = '';
      }
    };
    updatePreview();

    const ta = document.createElement('textarea');
    ta.className = 'code-block-textarea';
    ta.spellcheck = false;
    ta.rows = Math.max(2, String(initialCode).split('\n').length);
    ta.value = initialCode;
    ta.placeholder = '// Enter commands or configuration snippet...';

    langSelect.addEventListener('change', () => {
      box.setAttribute('data-lang', langSelect.value);
      updatePreview();
      if (callbacks.onChange) callbacks.onChange(true);
    });

    preview.addEventListener('click', (e) => {
      e.stopPropagation();
      const sel = window.getSelection ? String(window.getSelection()) : '';
      if (sel && sel.trim().length > 0) return;
      box.classList.add('is-focused');
      ta.focus();
      autoResizeTextarea(ta);
    });

    ta.addEventListener('focus', () => {
      box.classList.add('is-focused');
      autoResizeTextarea(ta);
    });

    ta.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== ta && document.activeElement !== langSelect) {
          box.classList.remove('is-focused');
          updatePreview();
        }
      }, 90);
    });

    ta.addEventListener('input', () => {
      box.setAttribute('data-code', ta.value);
      autoResizeTextarea(ta);
      if (callbacks.onChange) callbacks.onChange(false);
    });

    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Tab') {
        e.preventDefault();
        const s = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = `${ta.value.slice(0, s)}  ${ta.value.slice(end)}`;
        ta.selectionStart = s + 2;
        ta.selectionEnd = s + 2;
        box.setAttribute('data-code', ta.value);
        if (callbacks.onChange) callbacks.onChange(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        box.classList.remove('is-focused');
        updatePreview();
        if (callbacks.onExitAfter) callbacks.onExitAfter(box);
      } else if (e.key === 'Backspace' && ta.value === '' && ta.selectionStart === 0 && ta.selectionEnd === 0) {
        e.preventDefault();
        if (callbacks.onRemoveIsland) callbacks.onRemoveIsland(box);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (callbacks.onSave) callbacks.onSave();
      }
    });

    wrapper.appendChild(header);
    wrapper.appendChild(preview);
    wrapper.appendChild(ta);
    box.appendChild(wrapper);
    return box;
  }

  function createCodeIsland({ lang = 'bash', code = '' } = {}, callbacks = {}) {
    const box = document.createElement('div');
    box.setAttribute('data-lang', lang);
    box.setAttribute('data-code', code);
    return hydrateCodeIsland(box, callbacks);
  }

  /**
   * Build or hydrate an isolated zebra-striped Table island with per-cell contenteditable="true"
   * and in-place +Row/+Col/-Row/-Col DOM mutations (never wipes the page DOM).
   */
  function hydrateTableIsland(box, callbacks = {}) {
    let rows = [['Column 1', 'Column 2'], ['', '']];
    const rawJson = box.getAttribute('data-table-json');
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson);
        if (Array.isArray(parsed) && parsed.length > 0) rows = parsed;
      } catch (_) {}
    }

    const colCount = Math.max(1, rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 1));
    rows = rows.map((r) => {
      const arr = Array.isArray(r) ? r.map((c) => String(c ?? '')) : [];
      while (arr.length < colCount) arr.push('');
      return arr;
    });

    box.className = 'note-island note-table-island';
    box.setAttribute('contenteditable', 'false');
    box.dataset.hydrated = 'true';
    box.innerHTML = '';

    // Parse optional persisted column & overall table widths
    const rawCols = (box.getAttribute('data-col-widths') || '').trim();
    let colWidths = rawCols
      ? rawCols.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => Number.isFinite(n) && n >= 40 && n <= 1600)
      : null;
    if (colWidths && colWidths.length !== colCount) {
      while (colWidths.length < colCount) colWidths.push(160);
      colWidths = colWidths.slice(0, colCount);
    }
    const rawTw = parseInt(box.getAttribute('data-table-width') || '', 10);
    let tableWidth = Number.isFinite(rawTw) && rawTw >= 200 && rawTw <= 3200 ? rawTw : null;

    const wrap = document.createElement('div');
    wrap.className = 'notion-table-wrap';
    const scrollBox = document.createElement('div');
    scrollBox.className = 'notion-table-scroll';
    const table = document.createElement('table');
    table.className = 'notion-table';
    const colgroup = document.createElement('colgroup');
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');
    table.appendChild(colgroup);
    table.appendChild(thead);
    table.appendChild(tbody);
    scrollBox.appendChild(table);
    wrap.appendChild(scrollBox);

    const syncWidthAttrs = () => {
      if (Array.isArray(colWidths) && colWidths.length > 0) {
        box.setAttribute('data-col-widths', colWidths.map((n) => Math.round(n)).join(','));
      } else {
        box.removeAttribute('data-col-widths');
      }
      if (Number.isFinite(tableWidth) && tableWidth >= 200) {
        box.setAttribute('data-table-width', String(Math.round(tableWidth)));
      } else {
        box.removeAttribute('data-table-width');
      }
    };

    const applyWidths = () => {
      const currentCols = thead.querySelector('tr')?.children.length || colCount;
      colgroup.innerHTML = '';
      for (let c = 0; c < currentCols; c += 1) {
        const col = document.createElement('col');
        if (Array.isArray(colWidths) && Number.isFinite(colWidths[c]) && colWidths[c] >= 40) {
          col.style.width = `${Math.round(colWidths[c])}px`;
        }
        colgroup.appendChild(col);
      }
      if (Number.isFinite(tableWidth) && tableWidth >= 200) {
        table.style.width = `${Math.round(tableWidth)}px`;
        table.classList.add('has-custom-width');
      } else if (Array.isArray(colWidths) && colWidths.length > 0) {
        const total = colWidths.reduce((s, n) => s + n, 0);
        table.style.width = `${Math.max(260, Math.round(total))}px`;
        table.classList.add('has-custom-width');
      } else {
        table.style.width = '';
        table.classList.remove('has-custom-width');
      }
      syncWidthAttrs();
    };

    const syncJson = () => {
      const currentRows = Array.from(table.querySelectorAll('tr')).map((tr) =>
        Array.from(tr.querySelectorAll('th, td')).map((cell) => {
          const clone = cell.cloneNode(true);
          clone.querySelectorAll('.note-col-resizer').forEach((el) => el.remove());
          return (clone.textContent || '').replace(/\u00A0/g, ' ').trim();
        })
      );
      box.setAttribute('data-table-json', JSON.stringify(currentRows));
    };

    const attachColResizer = (thEl) => {
      const old = thEl.querySelector('.note-col-resizer');
      if (old) old.remove();
      const handle = document.createElement('span');
      handle.className = 'note-col-resizer';
      handle.setAttribute('contenteditable', 'false');
      handle.title = 'Drag to adjust column width';
      handle.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        handle.setPointerCapture(e.pointerId);
        const ths = Array.from(thead.querySelectorAll('th'));
        const colIdx = ths.indexOf(thEl);
        if (colIdx < 0) return;

        // Snapshot current rendered widths if table is still auto-sized
        if (!Array.isArray(colWidths) || colWidths.length !== ths.length) {
          colWidths = ths.map((el) => Math.max(60, Math.round(el.getBoundingClientRect().width || 140)));
        }
        const startX = e.clientX;
        const startColW = colWidths[colIdx];
        const startTotalW = colWidths.reduce((s, n) => s + n, 0);

        const onMove = (ev) => {
          const delta = ev.clientX - startX;
          const nextColW = Math.max(60, Math.min(1200, Math.round(startColW + delta)));
          colWidths[colIdx] = nextColW;
          tableWidth = Math.max(260, Math.min(3200, Math.round(startTotalW + (nextColW - startColW))));
          applyWidths();
        };
        const onUp = (ev) => {
          try { handle.releasePointerCapture(ev.pointerId); } catch (_) {}
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          syncWidthAttrs();
          if (callbacks.onChange) callbacks.onChange(true);
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      });
      thEl.appendChild(handle);
    };

    const makeCell = (tag, val) => {
      const cell = document.createElement(tag);
      cell.setAttribute('contenteditable', 'true');
      cell.className = 'note-table-cell';
      cell.textContent = val;

      cell.addEventListener('input', () => {
        syncJson();
        if (callbacks.onChange) callbacks.onChange(false);
      });

      cell.addEventListener('paste', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const text = (e.clipboardData ? e.clipboardData.getData('text/plain') : '').replace(/\r?\n/g, ' ');
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          range.deleteContents();
          const tNode = document.createTextNode(text);
          range.insertNode(tNode);
          range.setStartAfter(tNode);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        } else {
          cell.textContent += text;
        }
        syncJson();
        if (callbacks.onChange) callbacks.onChange(false);
      });

      cell.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          if (callbacks.onSave) callbacks.onSave();
          return;
        }
        if (e.key === 'Tab') {
          e.preventDefault();
          const allCells = Array.from(table.querySelectorAll('th, td'));
          const idx = allCells.indexOf(cell);
          const nextIdx = e.shiftKey ? idx - 1 : idx + 1;
          if (nextIdx >= 0 && nextIdx < allCells.length) {
            allCells[nextIdx].focus();
          } else if (!e.shiftKey && nextIdx >= allCells.length) {
            addRow();
            const updated = Array.from(table.querySelectorAll('th, td'));
            if (updated[idx + 1]) updated[idx + 1].focus();
          }
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const tr = cell.parentElement;
          const colIdx = Array.from(tr.children).indexOf(cell);
          const allTrs = Array.from(table.querySelectorAll('tr'));
          const rowIdx = allTrs.indexOf(tr);
          if (rowIdx + 1 < allTrs.length) {
            const nextCell = allTrs[rowIdx + 1].children[colIdx];
            if (nextCell) nextCell.focus();
          } else {
            addRow();
            const newTrs = Array.from(table.querySelectorAll('tr'));
            const nextCell = newTrs[newTrs.length - 1]?.children[colIdx];
            if (nextCell) nextCell.focus();
          }
        }
      });

      if (tag === 'th') attachColResizer(cell);
      return cell;
    };

    const headTr = document.createElement('tr');
    rows[0].forEach((val) => headTr.appendChild(makeCell('th', val)));
    thead.appendChild(headTr);

    rows.slice(1).forEach((r) => {
      const tr = document.createElement('tr');
      r.forEach((val) => tr.appendChild(makeCell('td', val)));
      tbody.appendChild(tr);
    });

    const addRow = () => {
      const cols = thead.querySelector('tr')?.children.length || 2;
      const tr = document.createElement('tr');
      for (let c = 0; c < cols; c += 1) tr.appendChild(makeCell('td', ''));
      tbody.appendChild(tr);
      syncJson();
      if (callbacks.onChange) callbacks.onChange(true);
    };

    const addCol = () => {
      const headRow = thead.querySelector('tr');
      const nextNum = (headRow?.children.length || 0) + 1;
      if (headRow) headRow.appendChild(makeCell('th', `Col ${nextNum}`));
      tbody.querySelectorAll('tr').forEach((tr) => tr.appendChild(makeCell('td', '')));
      if (Array.isArray(colWidths)) {
        colWidths.push(150);
        if (Number.isFinite(tableWidth)) tableWidth = Math.min(3200, tableWidth + 150);
      }
      applyWidths();
      syncJson();
      if (callbacks.onChange) callbacks.onChange(true);
    };

    const delRow = () => {
      const bodyRows = tbody.querySelectorAll('tr');
      if (bodyRows.length > 1) {
        bodyRows[bodyRows.length - 1].remove();
        syncJson();
        if (callbacks.onChange) callbacks.onChange(true);
      }
    };

    const delCol = () => {
      const headRow = thead.querySelector('tr');
      if (headRow && headRow.children.length > 1) {
        headRow.lastElementChild.remove();
        tbody.querySelectorAll('tr').forEach((tr) => {
          if (tr.lastElementChild) tr.lastElementChild.remove();
        });
        if (Array.isArray(colWidths) && colWidths.length > 1) {
          const removed = colWidths.pop();
          if (Number.isFinite(tableWidth)) tableWidth = Math.max(260, tableWidth - removed);
        }
        applyWidths();
        syncJson();
        if (callbacks.onChange) callbacks.onChange(true);
      }
    };

    const resetWidths = () => {
      colWidths = null;
      tableWidth = null;
      applyWidths();
      if (callbacks.onChange) callbacks.onChange(true);
    };

    // Overall table right-edge drag resizer
    const tableResizer = document.createElement('div');
    tableResizer.className = 'note-table-resizer';
    tableResizer.title = 'Drag to adjust overall table width';
    tableResizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      tableResizer.setPointerCapture(e.pointerId);
      const ths = Array.from(thead.querySelectorAll('th'));
      const baseCols = (Array.isArray(colWidths) && colWidths.length === ths.length)
        ? colWidths.slice()
        : ths.map((el) => Math.max(60, Math.round(el.getBoundingClientRect().width || 140)));
      const startTotal = Math.max(260, baseCols.reduce((s, n) => s + n, 0));
      const startX = e.clientX;

      const onMove = (ev) => {
        const nextTotal = Math.max(260, Math.min(2400, Math.round(startTotal + (ev.clientX - startX))));
        const scale = nextTotal / startTotal;
        colWidths = baseCols.map((w) => Math.max(60, Math.round(w * scale)));
        tableWidth = nextTotal;
        applyWidths();
      };
      const onUp = (ev) => {
        try { tableResizer.releasePointerCapture(ev.pointerId); } catch (_) {}
        tableResizer.removeEventListener('pointermove', onMove);
        tableResizer.removeEventListener('pointerup', onUp);
        tableResizer.removeEventListener('pointercancel', onUp);
        syncWidthAttrs();
        if (callbacks.onChange) callbacks.onChange(true);
      };
      tableResizer.addEventListener('pointermove', onMove);
      tableResizer.addEventListener('pointerup', onUp);
      tableResizer.addEventListener('pointercancel', onUp);
    });
    wrap.appendChild(tableResizer);

    const controls = document.createElement('div');
    controls.className = 'notion-table-controls';
    controls.innerHTML = `
      <button type="button" class="btn btn-xs" data-t-add-row>+ Row</button>
      <button type="button" class="btn btn-xs" data-t-add-col>+ Col</button>
      <button type="button" class="btn btn-xs" data-t-del-row>- Row</button>
      <button type="button" class="btn btn-xs" data-t-del-col>- Col</button>
      <button type="button" class="btn btn-xs" data-t-reset-w title="Reset column and table widths to auto">Reset Width</button>
      <button type="button" class="btn btn-xs btn-danger" data-t-remove style="margin-left:auto">Remove Table</button>
    `;
    controls.querySelector('[data-t-add-row]').addEventListener('click', (e) => { e.stopPropagation(); addRow(); });
    controls.querySelector('[data-t-add-col]').addEventListener('click', (e) => { e.stopPropagation(); addCol(); });
    controls.querySelector('[data-t-del-row]').addEventListener('click', (e) => { e.stopPropagation(); delRow(); });
    controls.querySelector('[data-t-del-col]').addEventListener('click', (e) => { e.stopPropagation(); delCol(); });
    controls.querySelector('[data-t-reset-w]').addEventListener('click', (e) => { e.stopPropagation(); resetWidths(); });
    controls.querySelector('[data-t-remove]').addEventListener('click', (e) => {
      e.stopPropagation();
      if (callbacks.onRemoveIsland) callbacks.onRemoveIsland(box);
      else box.remove();
    });

    wrap.appendChild(controls);
    box.appendChild(wrap);
    applyWidths();
    syncJson();
    return box;
  }

  function createTableIsland({ rows, colWidths, tableWidth } = {}, callbacks = {}) {
    const box = document.createElement('div');
    const safeRows = Array.isArray(rows) && rows.length > 0 ? rows : [['Column 1', 'Column 2'], ['', '']];
    box.setAttribute('data-table-json', JSON.stringify(safeRows));
    if (Array.isArray(colWidths) && colWidths.length > 0) {
      box.setAttribute('data-col-widths', colWidths.map((n) => Math.round(n)).join(','));
    }
    if (Number.isFinite(Number(tableWidth)) && Number(tableWidth) >= 200) {
      box.setAttribute('data-table-width', String(Math.round(Number(tableWidth))));
    }
    return hydrateTableIsland(box, callbacks);
  }

  /**
   * Ensure every checklist <li> (including nested checklists) has a clickable non-editable checkbox marker span
   * without using <input type="checkbox"> (avoids caret traps & innerHTML loss).
   */
  function hydrateChecklists(editorRoot, callbacks = {}) {
    if (!editorRoot) return;
    editorRoot.querySelectorAll('ul.note-checklist li').forEach((li) => {
      if (!li.hasAttribute('data-checked')) {
        li.setAttribute('data-checked', 'false');
      }
      let box = li.querySelector(':scope > span.note-check-box');
      if (!box) {
        box = document.createElement('span');
        box.className = 'note-check-box';
        box.setAttribute('contenteditable', 'false');
        box.setAttribute('role', 'checkbox');
        box.setAttribute('aria-label', 'Toggle checklist item');
        li.insertBefore(box, li.firstChild);
      }
      box.setAttribute('aria-checked', li.getAttribute('data-checked') === 'true' ? 'true' : 'false');
      if (!box.dataset.bound) {
        box.dataset.bound = 'true';
        box.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const next = li.getAttribute('data-checked') === 'true' ? 'false' : 'true';
          li.setAttribute('data-checked', next);
          box.setAttribute('aria-checked', next);
          if (callbacks.onChange) callbacks.onChange(true);
        });
      }
    });
  }

  /**
   * Upgrade all code/table islands and checklist markers inside editorRoot in a single pass.
   */
  function hydrateIslands(editorRoot, callbacks = {}) {
    if (!editorRoot) return;
    editorRoot.querySelectorAll('.note-code-island').forEach((el) => {
      if (el.dataset.hydrated !== 'true') {
        hydrateCodeIsland(el, callbacks);
      }
    });
    editorRoot.querySelectorAll('.note-table-island').forEach((el) => {
      if (el.dataset.hydrated !== 'true') {
        hydrateTableIsland(el, callbacks);
      }
    });
    hydrateChecklists(editorRoot, callbacks);
    ensureIslandGuardians(editorRoot);
  }

  /**
   * Produce a clean, canonical HTML snapshot of editorRoot (stripping transient blob: img[src],
   * .is-uploading figures, and live widget DOM inside code/table islands while keeping data-* synced).
   */
  function extractCanonicalSnapshotHtml(editorRoot) {
    if (!editorRoot) return '<p><br></p>';
    const clone = editorRoot.cloneNode(true);

    clone.querySelectorAll('.is-uploading, .note-image-toolbar, .note-image-resize-handle').forEach((el) => el.remove());
    clone.querySelectorAll('figure.note-image-island').forEach((fig) => {
      fig.classList.remove('is-selected');
      const img = fig.querySelector('img');
      if (img) {
        img.removeAttribute('src');
        img.classList.remove('is-loaded');
      }
    });

    // Sync code islands to lightweight canonical placeholders
    const liveCodes = editorRoot.querySelectorAll('.note-code-island');
    const cloneCodes = clone.querySelectorAll('.note-code-island');
    cloneCodes.forEach((cEl, i) => {
      const live = liveCodes[i];
      const ta = live ? live.querySelector('textarea.code-block-textarea') : null;
      const sel = live ? live.querySelector('select.code-lang-select') : null;
      if (sel) cEl.setAttribute('data-lang', sel.value);
      if (ta) cEl.setAttribute('data-code', ta.value);
      cEl.removeAttribute('data-hydrated');
      cEl.classList.remove('is-focused');
      cEl.innerHTML = '';
    });

    // Sync table islands to lightweight canonical placeholders
    const liveTables = editorRoot.querySelectorAll('.note-table-island');
    const cloneTables = clone.querySelectorAll('.note-table-island');
    cloneTables.forEach((cEl, i) => {
      const live = liveTables[i];
      if (live) {
        const tbl = live.querySelector('table');
        if (tbl) {
          const rows = Array.from(tbl.querySelectorAll('tr')).map((tr) =>
            Array.from(tr.querySelectorAll('th, td')).map((cell) => {
              const cc = cell.cloneNode(true);
              cc.querySelectorAll('.note-col-resizer').forEach((el) => el.remove());
              return (cc.textContent || '').replace(/\u00A0/g, ' ').trim();
            })
          );
          cEl.setAttribute('data-table-json', JSON.stringify(rows));
        }
        const cw = live.getAttribute('data-col-widths');
        if (cw) cEl.setAttribute('data-col-widths', cw);
        else cEl.removeAttribute('data-col-widths');
        const tw = live.getAttribute('data-table-width');
        if (tw) cEl.setAttribute('data-table-width', tw);
        else cEl.removeAttribute('data-table-width');
      }
      cEl.removeAttribute('data-hydrated');
      cEl.innerHTML = '';
    });

    return clone.innerHTML || '<p><br></p>';
  }

  window.NotesIslands = Object.freeze({
    CODE_LANGS,
    createGuardianParagraph,
    ensureIslandGuardians,
    createCodeIsland,
    createTableIsland,
    hydrateCodeIsland,
    hydrateTableIsland,
    hydrateChecklists,
    hydrateIslands,
    extractCanonicalSnapshotHtml
  });
})();
