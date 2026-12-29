(() => {
  'use strict';

  const Schema = window.NotesSchema;

  function escapeHtml(str) {
    return Schema ? Schema.escapeHtml(str) : String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function unescapeHtml(str) {
    return Schema ? Schema.unescapeHtml(str) : String(str ?? '');
  }

  function normalizeClipboardText(rawText) {
    return String(rawText ?? '')
      .replace(/\uFEFF/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00A0/g, ' ')
      .replace(/\t/g, '  ');
  }

  function isStandaloneBreakMarker(trimmedLine) {
    return /^(?:<br\s*\/?>|&nbsp;|\u00A0)$/i.test(trimmedLine);
  }

  function isPipeTableStart(lines, idx) {
    return (
      idx + 1 < lines.length &&
      lines[idx].includes('|') &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[idx + 1])
    );
  }

  function parsePipeTable(lines, startIdx) {
    const splitRow = (row) => {
      const stripped = row.trim().replace(/^\|/, '').replace(/\|$/, '');
      const cells = [];
      let cur = '';
      for (let i = 0; i < stripped.length; i += 1) {
        if (stripped[i] === '\\' && stripped[i + 1] === '|') {
          cur += '|';
          i += 1;
        } else if (stripped[i] === '|') {
          cells.push(cur.trim());
          cur = '';
        } else {
          cur += stripped[i];
        }
      }
      cells.push(cur.trim());
      return cells;
    };
    const header = splitRow(lines[startIdx]);
    const rows = [header];
    let i = startIdx + 2;
    while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
      const cells = splitRow(lines[i]);
      while (cells.length < header.length) cells.push('');
      rows.push(cells.slice(0, header.length));
      i += 1;
    }
    return { rows, nextIndex: i };
  }

  /**
   * Render inline Markdown (bold, italic, underline, inline code, strike, links,
   * and allowlisted semantic <span data-fg> / <mark data-bg> / <u>) safely
   * without corrupting Cron expressions, file globs (*.log), or snake__case identifiers.
   */
  function renderInlineHtml(text, escFn = escapeHtml) {
    const raw = String(text || '');
    if (!raw) return '';

    const inlineCodes = [];
    let s = raw.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = inlineCodes.length;
      inlineCodes.push(`<code>${escFn(code)}</code>`);
      return `@@INLINECODE_${idx}@@`;
    });

    // Extract allowlisted semantic inline HTML tags before escaping remaining text
    const safeFragments = [];
    s = s.replace(
      /<(span|mark|u)\b([^>]*)>([\s\S]*?)<\/\1>/gi,
      (full) => {
        const sanitized = Schema ? Schema.sanitizeHtml(full).html : escFn(full);
        if (!sanitized) return '';
        const idx = safeFragments.length;
        safeFragments.push(sanitized);
        return `@@SAFEHTML_${idx}@@`;
      }
    );

    s = escFn(s);

    const inlineLinks = [];
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      const decodedHref = href.replace(/&amp;/g, '&');
      if (Schema ? Schema.isSafeLinkUrl(decodedHref) : /^(https?:\/\/|mailto:|ssh:\/\/)/i.test(decodedHref)) {
        const idx = inlineLinks.length;
        inlineLinks.push(`<a href="${escFn(decodedHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
        return `@@INLINELINK_${idx}@@`;
      }
      return label;
    });

    // Single-line, boundary-aware inline emphasis (avoids globs /*.log, cron */15 * * * *, and snake_case__vars)
    s = s.replace(/(^|[\s([{"'])\*\*(?=\S)([^\n*]*?\S)\*\*(?=$|[\s)\]}"']|[.,;:!?](?:$|\s))/g, '$1<strong>$2</strong>');
    s = s.replace(/(^|[\s([{"'])__(?=\S)([^\n_]*?\S)__(?=$|[\s)\]}"']|[.,;:!?](?:$|\s))/g, '$1<strong>$2</strong>');
    s = s.replace(/(^|[\s([{"'])\*(?=[^\s*])([^\n*]*?[^\s*])\*(?=$|[\s)\]}"']|[.,;:!?](?:$|\s))/g, '$1<em>$2</em>');
    s = s.replace(/(^|[\s([{"'])~~(?=\S)([^\n~]*?\S)~~(?=$|[\s)\]}"']|[.,;:!?](?:$|\s))/g, '$1<del>$2</del>');

    s = s.replace(/@@INLINELINK_(\d+)@@/g, (_, idx) => inlineLinks[Number(idx)] || '');
    s = s.replace(/@@SAFEHTML_(\d+)@@/g, (_, idx) => safeFragments[Number(idx)] || '');
    s = s.replace(/@@INLINECODE_(\d+)@@/g, (_, idx) => inlineCodes[Number(idx)] || '');
    return s;
  }

  function buildImageFigureHtml({ src, alt = 'image', align = 'center', width = null, dataW = null, dataH = null }) {
    const norm = Schema ? Schema.normalizeAssetPath(src) : src;
    if (!norm) return '';
    const safeAlign = Schema && Schema.ALIGN_TOKENS.includes(align) ? align : 'center';
    const attrs = [
      `data-asset-src="${escapeHtml(norm)}"`,
      `alt="${escapeHtml(alt || 'image')}"`,
      'draggable="false"',
      'decoding="async"'
    ];
    if (width && Number(width) >= 60) attrs.push(`width="${Math.min(2400, Math.round(Number(width)))}"`);
    if (dataW && Number(dataW) > 0) attrs.push(`data-w="${Math.round(Number(dataW))}"`);
    if (dataH && Number(dataH) > 0) attrs.push(`data-h="${Math.round(Number(dataH))}"`);
    return `<figure class="note-island note-image-island" contenteditable="false" data-align="${safeAlign}"><img ${attrs.join(' ')}></figure>`;
  }

  function parseHtmlFigureOrImgLine(trimmedLine) {
    if (!/^<(?:figure|img)\b/i.test(trimmedLine)) return null;
    const alignMatch = trimmedLine.match(/<figure\b[^>]*\bdata-align\s*=\s*["']([^"']+)["']/i);
    const imgMatch = trimmedLine.match(/<img\b([^>]*)>/i);
    if (!imgMatch) return null;

    const attrStr = imgMatch[1];
    const getAttr = (name) => {
      const m = attrStr.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
      return m ? unescapeHtml(m[1] ?? m[2] ?? '') : '';
    };

    const src = getAttr('data-asset-src') || getAttr('src');
    const norm = Schema ? Schema.normalizeAssetPath(src) : src;
    if (!norm) return null;

    return {
      src: norm,
      alt: getAttr('alt') || 'image',
      align: alignMatch ? alignMatch[1].toLowerCase() : 'center',
      width: getAttr('width') || null,
      dataW: getAttr('data-w') || null,
      dataH: getAttr('data-h') || null
    };
  }

  function buildCodeIslandHtml(lang, code) {
    const safeLang = String(lang || 'bash').trim() || 'bash';
    return `<div class="note-island note-code-island" contenteditable="false" data-lang="${escapeHtml(safeLang)}" data-code="${escapeHtml(code || '')}"></div>`;
  }

  function parseTableWidthsComment(trimmedLine) {
    const m = String(trimmedLine || '').match(/^<!--\s*table-widths\s*:\s*([^>]+?)\s*-->$/i);
    if (!m) return null;
    const body = m[1];
    let colWidths = null;
    let tableWidth = null;
    const parts = body.split(';').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      const tw = part.match(/^table-w\s*[:=]\s*(\d+)$/i);
      if (tw) {
        const n = parseInt(tw[1], 10);
        if (Number.isFinite(n) && n >= 200 && n <= 3200) tableWidth = n;
        continue;
      }
      const nums = part.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => Number.isFinite(n) && n >= 40 && n <= 1600);
      if (nums.length > 0) colWidths = nums;
    }
    if (!colWidths && !tableWidth) return null;
    return { colWidths, tableWidth };
  }

  function formatTableWidthsComment(colWidths, tableWidth) {
    const segs = [];
    if (Array.isArray(colWidths) && colWidths.length > 0) {
      const valid = colWidths.map((n) => Math.round(Number(n))).filter((n) => Number.isFinite(n) && n >= 40 && n <= 1600);
      if (valid.length > 0) segs.push(valid.join(','));
    }
    const tw = Math.round(Number(tableWidth));
    if (Number.isFinite(tw) && tw >= 200 && tw <= 3200) {
      segs.push(`table-w: ${tw}`);
    }
    return segs.length > 0 ? `<!-- table-widths: ${segs.join('; ')} -->` : '';
  }

  function buildTableIslandHtml(rows, meta = null) {
    const safeRows = Array.isArray(rows) && rows.length > 0 ? rows : [['Column 1', 'Column 2'], ['', '']];
    const attrs = [`data-table-json="${escapeHtml(JSON.stringify(safeRows))}"`];
    if (meta && Array.isArray(meta.colWidths) && meta.colWidths.length > 0) {
      const valid = meta.colWidths.map((n) => Math.round(Number(n))).filter((n) => Number.isFinite(n) && n >= 40 && n <= 1600);
      if (valid.length > 0) attrs.push(`data-col-widths="${valid.join(',')}"`);
    }
    if (meta && Number.isFinite(Number(meta.tableWidth)) && Number(meta.tableWidth) >= 200) {
      attrs.push(`data-table-width="${Math.min(3200, Math.round(Number(meta.tableWidth)))}"`);
    }
    return `<div class="note-island note-table-island" contenteditable="false" ${attrs.join(' ')}></div>`;
  }

  function parseListLineInfo(line) {
    const raw = String(line || '');
    let indent = 0;
    let idx = 0;
    while (idx < raw.length && (raw[idx] === ' ' || raw[idx] === '\t')) {
      indent += raw[idx] === '\t' ? 2 : 1;
      idx += 1;
    }
    const rest = raw.slice(idx);
    const cm = rest.match(/^[-*+]\s+\[([ xX])\]\s*(.*)$/);
    if (cm) {
      return { kind: 'checklist', indent, checked: cm[1].toLowerCase() === 'x', text: cm[2], start: 1 };
    }
    const bm = rest.match(/^[-*+]\s+(.*)$/);
    if (bm) {
      return { kind: 'ul', indent, checked: false, text: bm[1], start: 1 };
    }
    const nm = rest.match(/^(\d+)\.\s+(.*)$/);
    if (nm) {
      const num = parseInt(nm[1], 10);
      return { kind: 'ol', indent, checked: false, text: nm[2], start: Number.isFinite(num) && num >= 1 ? num : 1 };
    }
    return null;
  }

  function renderListTreeToHtml(listNode, escFn) {
    const tag = listNode.kind === 'ol' ? 'ol' : 'ul';
    const openAttrs = listNode.kind === 'checklist'
      ? ' class="note-checklist"'
      : (listNode.kind === 'ol' && listNode.start > 1 ? ` start="${listNode.start}"` : '');
    const itemsHtml = (listNode.items || []).map((item) => {
      const liAttr = listNode.kind === 'checklist' ? ` data-checked="${item.checked ? 'true' : 'false'}"` : '';
      const textHtml = renderInlineHtml(item.text, escFn) || '<br>';
      const childrenHtml = (item.children || []).map((ch) => renderListTreeToHtml(ch, escFn)).join('');
      return `<li${liAttr}>${textHtml}${childrenHtml}</li>`;
    }).join('');
    return `<${tag}${openAttrs}>${itemsHtml}</${tag}>`;
  }

  function parseNestedListBlock(lines, startIdx, escFn) {
    const first = parseListLineInfo(lines[startIdx]);
    if (!first) return null;

    const rootList = { kind: first.kind, start: first.start, indent: first.indent, items: [] };
    const stack = [rootList];
    let i = startIdx;

    while (i < lines.length) {
      const info = parseListLineInfo(lines[i]);
      if (!info) break;

      // Top-level switch between different list kinds ends the current list block
      if (info.indent <= rootList.indent && info.kind !== rootList.kind) {
        break;
      }

      // Pop back to matching or parent indent level
      while (stack.length > 1 && info.indent < stack[stack.length - 1].indent) {
        stack.pop();
      }

      let current = stack[stack.length - 1];
      if (info.indent > current.indent) {
        // Attach nested child list to the last <li> of current list (Notion-style)
        if (current.items.length > 0) {
          const parentItem = current.items[current.items.length - 1];
          const childList = { kind: info.kind, start: info.start, indent: info.indent, items: [] };
          parentItem.children.push(childList);
          stack.push(childList);
          current = childList;
        }
      } else if (info.kind !== current.kind) {
        if (stack.length === 1) break;
        // Sibling nested list of a different kind under the same parent <li>
        stack.pop();
        const grand = stack[stack.length - 1];
        if (grand.items.length > 0) {
          const parentItem = grand.items[grand.items.length - 1];
          const childList = { kind: info.kind, start: info.start, indent: info.indent, items: [] };
          parentItem.children.push(childList);
          stack.push(childList);
          current = childList;
        }
      }

      current.items.push({ text: info.text, checked: info.checked, children: [] });
      i += 1;
    }

    return { html: renderListTreeToHtml(rootList, escFn), nextIndex: i };
  }

  function renderListTreeToMarkdown(listNode, depth = 0) {
    const pad = '  '.repeat(depth);
    const lines = [];
    const startNum = listNode.kind === 'ol' && Number.isFinite(Number(listNode.start)) && Number(listNode.start) >= 1
      ? Math.round(Number(listNode.start))
      : 1;

    (listNode.items || []).forEach((item, idx) => {
      const normalized = typeof item === 'string'
        ? { text: item, checked: false, children: [] }
        : { text: item.text ?? '', checked: Boolean(item.checked), children: Array.isArray(item.children) ? item.children : [] };
      if (listNode.kind === 'checklist') {
        lines.push(`${pad}- [${normalized.checked ? 'x' : ' '}] ${normalized.text}`);
      } else if (listNode.kind === 'ol') {
        lines.push(`${pad}${startNum + idx}. ${normalized.text}`);
      } else {
        lines.push(`${pad}- ${normalized.text}`);
      }
      for (const childList of normalized.children) {
        const sub = renderListTreeToMarkdown(childList, depth + 1);
        if (sub) lines.push(sub);
      }
    });
    return lines.join('\n');
  }

  /**
   * 3-step pipeline: parse Markdown blocks & fenced code FIRST, sanitize inline/HTML fragments
   * through NotesSchema, and emit canonical editor HTML (preserving 1:1 blank spacing lines).
   */
  function parseMarkdownToCanonicalHtml(mdText, escFn = escapeHtml) {
    const norm = String(mdText ?? '').replace(/\uFEFF/g, '').replace(/\r\n?/g, '\n');

    if (norm === '' || norm === '\n') {
      return { pageTitle: '', html: '<p><br></p>', blockCount: 1 };
    }
    if (/^\n+$/.test(norm)) {
      const parts = Array.from({ length: norm.length }, () => '<p class="note-spacer"><br></p>');
      return { pageTitle: '', html: parts.join(''), blockCount: parts.length };
    }

    const body = norm.replace(/\n$/, '');
    const lines = body.split('\n');
    let i = 0;
    let pageTitle = '';
    const htmlBlocks = [];

    const pushSpacer = () => htmlBlocks.push('<p class="note-spacer"><br></p>');

    // Promote leading "# Title" on line 0 into page header title
    if (lines.length > 0) {
      const titleMatch = lines[0].match(/^#\s+(.+)$/);
      if (titleMatch) {
        pageTitle = titleMatch[1].trim();
        i = 1;
        let bCount = 0;
        while (i < lines.length && lines[i].trim() === '') {
          bCount += 1;
          i += 1;
        }
        if (i === lines.length) {
          const emptyCount = Math.max(1, bCount);
          for (let k = 0; k < emptyCount; k += 1) pushSpacer();
          return { pageTitle, html: htmlBlocks.join(''), blockCount: htmlBlocks.length };
        }
        const extraSpacers = Math.max(0, bCount - 1);
        for (let k = 0; k < extraSpacers; k += 1) pushSpacer();
      } else {
        let leadingBlanks = 0;
        while (i < lines.length && lines[i].trim() === '') {
          leadingBlanks += 1;
          i += 1;
        }
        if (i < lines.length && leadingBlanks === 1 && /^#\s+(.+)$/.test(lines[i])) {
          pageTitle = lines[i].match(/^#\s+(.+)$/)[1].trim();
          i += 1;
          let afterTitleBlanks = 0;
          while (i < lines.length && lines[i].trim() === '') {
            afterTitleBlanks += 1;
            i += 1;
          }
          const extra = i === lines.length ? Math.max(1, afterTitleBlanks) : Math.max(0, afterTitleBlanks - 1);
          for (let k = 0; k < extra; k += 1) pushSpacer();
        } else {
          for (let k = 0; k < leadingBlanks; k += 1) pushSpacer();
        }
      }
    }

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (trimmed === '') {
        let bCount = 0;
        while (i < lines.length && lines[i].trim() === '') {
          bCount += 1;
          i += 1;
        }
        const spacerCount = i < lines.length ? Math.max(0, bCount - 1) : bCount;
        for (let k = 0; k < spacerCount; k += 1) pushSpacer();
        continue;
      }

      if (isStandaloneBreakMarker(trimmed)) {
        pushSpacer();
        i += 1;
        continue;
      }

      // 1. Fenced code block (parsed BEFORE HTML sanitization so raw code is untouched)
      const fenceMatch = line.match(/^(`{3,})([a-zA-Z0-9_-]*)\s*$/);
      if (fenceMatch) {
        const fenceTicks = fenceMatch[1];
        const lang = fenceMatch[2] || 'text';
        const closeRe = new RegExp(`^${fenceTicks}\\s*$`);
        const codeLines = [];
        i += 1;
        while (i < lines.length && !closeRe.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length && closeRe.test(lines[i])) i += 1;
        htmlBlocks.push(buildCodeIslandHtml(lang, codeLines.join('\n')));
        continue;
      }

      // 2. Divider
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(trimmed)) {
        htmlBlocks.push('<hr>');
        i += 1;
        continue;
      }

      // 3. Headings
      const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (hMatch) {
        const lvl = Math.min(3, hMatch[1].length);
        htmlBlocks.push(`<h${lvl}>${renderInlineHtml(hMatch[2], escFn) || '<br>'}</h${lvl}>`);
        i += 1;
        continue;
      }

      // 4. Standalone HTML <figure>/<img> or Markdown ![alt](src)
      const htmlImg = parseHtmlFigureOrImgLine(trimmed);
      if (htmlImg) {
        const fig = buildImageFigureHtml(htmlImg);
        if (fig) htmlBlocks.push(fig);
        i += 1;
        continue;
      }
      const mdImgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/);
      if (mdImgMatch) {
        const fig = buildImageFigureHtml({ src: mdImgMatch[2], alt: mdImgMatch[1] || 'image' });
        if (fig) htmlBlocks.push(fig);
        i += 1;
        continue;
      }

      // 5. Pipe Table (with optional <!-- table-widths: ... --> metadata comment)
      const tableMetaComment = parseTableWidthsComment(trimmed);
      if (tableMetaComment && isPipeTableStart(lines, i + 1)) {
        const parsedTable = parsePipeTable(lines, i + 1);
        htmlBlocks.push(buildTableIslandHtml(parsedTable.rows, tableMetaComment));
        i = parsedTable.nextIndex;
        continue;
      }
      if (isPipeTableStart(lines, i)) {
        const parsedTable = parsePipeTable(lines, i);
        htmlBlocks.push(buildTableIslandHtml(parsedTable.rows));
        i = parsedTable.nextIndex;
        continue;
      }

      // 6. Blockquote / Callout
      if (/^>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        const qHtml = qLines.map((l) => renderInlineHtml(l, escFn)).join('<br>');
        htmlBlocks.push(`<blockquote>${qHtml || '<br>'}</blockquote>`);
        continue;
      }

      // 7–9. Nested Checklist / Bullet List / Numbered List (with ol[start])
      const listInfo = parseListLineInfo(line);
      if (listInfo) {
        const parsedList = parseNestedListBlock(lines, i, escFn);
        if (parsedList) {
          htmlBlocks.push(parsedList.html);
          i = parsedList.nextIndex;
          continue;
        }
      }

      // 10. Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !isStandaloneBreakMarker(lines[i].trim()) &&
        !/^`{3,}/.test(lines[i]) &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^>\s?/.test(lines[i]) &&
        !parseListLineInfo(lines[i]) &&
        !/^(\*{3,}|-{3,}|_{3,})\s*$/.test(lines[i].trim()) &&
        !/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.test(lines[i].trim()) &&
        !parseHtmlFigureOrImgLine(lines[i].trim()) &&
        !(parseTableWidthsComment(lines[i].trim()) && isPipeTableStart(lines, i + 1)) &&
        !isPipeTableStart(lines, i)
      ) {
        pLines.push(lines[i]);
        i += 1;
      }
      const pHtml = pLines.map((l) => renderInlineHtml(l, escFn)).join('<br>');
      htmlBlocks.push(`<p>${pHtml || '<br>'}</p>`);
    }

    if (htmlBlocks.length === 0) {
      htmlBlocks.push('<p><br></p>');
    }

    return {
      pageTitle,
      html: htmlBlocks.join(''),
      blockCount: htmlBlocks.length
    };
  }

  /**
   * Parse multi-line Notepad/plain clipboard text into canonical HTML preserving blank lines 1:1.
   */
  function parsePastedPlainTextToHtml(rawText, escFn = escapeHtml) {
    let norm = normalizeClipboardText(rawText);
    if (!norm) return '<p><br></p>';
    if (norm.endsWith('\n') && !norm.endsWith('\n\n')) {
      norm = norm.slice(0, -1);
    }

    const lines = norm.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (trimmed === '' || isStandaloneBreakMarker(trimmed)) {
        out.push('<p class="note-spacer"><br></p>');
        i += 1;
        continue;
      }

      const fenceMatch = line.match(/^(`{3,})([a-zA-Z0-9_-]*)\s*$/);
      if (fenceMatch) {
        const fenceTicks = fenceMatch[1];
        const lang = fenceMatch[2] || 'bash';
        const closeRe = new RegExp(`^${fenceTicks}\\s*$`);
        const codeLines = [];
        i += 1;
        while (i < lines.length && !closeRe.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length && closeRe.test(lines[i])) i += 1;
        out.push(buildCodeIslandHtml(lang, codeLines.join('\n')));
        continue;
      }

      if (isPipeTableStart(lines, i)) {
        const parsedTable = parsePipeTable(lines, i);
        out.push(buildTableIslandHtml(parsedTable.rows));
        i = parsedTable.nextIndex;
        continue;
      }

      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(trimmed)) {
        out.push('<hr>');
        i += 1;
        continue;
      }

      const hMatch = line.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        const lvl = Math.min(3, hMatch[1].length);
        out.push(`<h${lvl}>${renderInlineHtml(hMatch[2], escFn)}</h${lvl}>`);
        i += 1;
        continue;
      }

      const mdImg = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/);
      if (mdImg) {
        const fig = buildImageFigureHtml({ src: mdImg[2], alt: mdImg[1] || 'image' });
        if (fig) out.push(fig);
        i += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        out.push(`<blockquote>${qLines.map((l) => renderInlineHtml(l, escFn)).join('<br>')}</blockquote>`);
        continue;
      }

      if (/^\s*(?:[-*+•]\s+)?\[([ xX])\]\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          const tm = lines[i].match(/^\s*(?:[-*+•]\s+)?\[([ xX])\]\s+(.*)$/);
          if (!tm) break;
          items.push(`<li data-checked="${tm[1].toLowerCase() === 'x'}">${renderInlineHtml(tm[2], escFn) || '<br>'}</li>`);
          i += 1;
        }
        out.push(`<ul class="note-checklist">${items.join('')}</ul>`);
        continue;
      }

      if (/^\s*[-*+•]\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          if (/^\s*(?:[-*+•]\s+)?\[([ xX])\]\s+/.test(lines[i])) break;
          const bm = lines[i].match(/^\s*[-*+•]\s+(.*)$/);
          if (!bm) break;
          items.push(`<li>${renderInlineHtml(bm[1], escFn) || '<br>'}</li>`);
          i += 1;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items = [];
        while (i < lines.length) {
          const nm = lines[i].match(/^\s*\d+[.)]\s+(.*)$/);
          if (!nm) break;
          items.push(`<li>${renderInlineHtml(nm[1], escFn) || '<br>'}</li>`);
          i += 1;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      out.push(`<p>${renderInlineHtml(line, escFn)}</p>`);
      i += 1;
    }

    return out.join('') || '<p><br></p>';
  }

  // --------------------------------------------------------------------------
  // Serialization: Canonical DOM / Canonical HTML -> GitHub-Flavored Markdown
  // --------------------------------------------------------------------------

  function serializeBlocksArrayToMarkdown(pageTitle, blockList) {
    const safeBlocks = Array.isArray(blockList) && blockList.length > 0 ? blockList : [{ kind: 'spacer' }];
    const cleanTitle = String(pageTitle || '').trim();
    const hasContent = safeBlocks.some((b) => b.kind !== 'spacer');

    if (!hasContent) {
      const spacerCount = Math.max(1, safeBlocks.length);
      if (!cleanTitle) return '\n'.repeat(spacerCount);
      return spacerCount === 1
        ? `# ${cleanTitle}\n`
        : `# ${cleanTitle}${'\n'.repeat(spacerCount + 1)}`;
    }

    const renderBlock = (b) => {
      switch (b.kind) {
        case 'h1': return `# ${b.text}`;
        case 'h2': return `## ${b.text}`;
        case 'h3': return `### ${b.text}`;
        case 'hr': return '---';
        case 'blockquote':
          return String(b.text || '').split('\n').map((l) => `> ${l}`).join('\n');
        case 'ul':
        case 'ol':
        case 'checklist':
          return renderListTreeToMarkdown(b, 0);
        case 'code': {
          const lang = String(b.lang || 'text').trim() || 'text';
          const rawCode = String(b.code || '');
          const tickMatches = rawCode.match(/`+/g) || [];
          const maxTicks = tickMatches.reduce((m, t) => Math.max(m, t.length), 2);
          const fence = '`'.repeat(Math.max(3, maxTicks + 1));
          return `${fence}${lang}\n${rawCode}\n${fence}`;
        }
        case 'table': {
          const rows = Array.isArray(b.rows) && b.rows.length > 0 ? b.rows : [['Col 1', 'Col 2']];
          const cols = Math.max(1, rows[0].length);
          const fmtRow = (r) =>
            `| ${Array.from({ length: cols }, (_, c) => String(r[c] ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')).join(' | ')} |`;
          const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
          const metaLine = formatTableWidthsComment(b.colWidths, b.tableWidth);
          const tableLines = [fmtRow(rows[0]), sep, ...rows.slice(1).map(fmtRow)];
          return metaLine ? `${metaLine}\n${tableLines.join('\n')}` : tableLines.join('\n');
        }
        case 'image': {
          const norm = Schema ? Schema.normalizeAssetPath(b.src) : b.src;
          if (!norm) return '';
          const alt = String(b.alt || 'image').replace(/[\r\n"]/g, ' ').trim() || 'image';
          const hasRichMeta = Boolean(
            (b.width && Number(b.width) >= 60) ||
            (b.align && b.align !== 'center') ||
            (b.dataW && Number(b.dataW) > 0 && b.dataH && Number(b.dataH) > 0)
          );
          if (!hasRichMeta) {
            return `![${alt}](${norm})`;
          }
          const safeAlign = Schema && Schema.ALIGN_TOKENS.includes(b.align) ? b.align : 'center';
          const imgAttrs = [`src="${escapeHtml(norm)}"`, `alt="${escapeHtml(alt)}"`];
          if (b.width && Number(b.width) >= 60) imgAttrs.push(`width="${Math.round(Number(b.width))}"`);
          if (b.dataW && Number(b.dataW) > 0) imgAttrs.push(`data-w="${Math.round(Number(b.dataW))}"`);
          if (b.dataH && Number(b.dataH) > 0) imgAttrs.push(`data-h="${Math.round(Number(b.dataH))}"`);
          return `<figure data-align="${safeAlign}"><img ${imgAttrs.join(' ')}></figure>`;
        }
        default:
          return b.text || '';
      }
    };

    let idx = 0;
    let leadingSpacers = 0;
    while (idx < safeBlocks.length && safeBlocks[idx].kind === 'spacer') {
      leadingSpacers += 1;
      idx += 1;
    }

    let out = '';
    if (cleanTitle) {
      out += `# ${cleanTitle}${'\n'.repeat(leadingSpacers + 2)}`;
    } else if (leadingSpacers > 0) {
      out += '\n'.repeat(leadingSpacers);
    }

    while (idx < safeBlocks.length) {
      const contentBlock = safeBlocks[idx];
      const rendered = renderBlock(contentBlock);
      idx += 1;

      let gapSpacers = 0;
      while (idx < safeBlocks.length && safeBlocks[idx].kind === 'spacer') {
        gapSpacers += 1;
        idx += 1;
      }

      if (!rendered) {
        if (gapSpacers > 0) out += '\n'.repeat(gapSpacers);
        continue;
      }

      out += rendered;
      if (idx < safeBlocks.length) {
        out += '\n'.repeat(gapSpacers + 2);
      } else {
        out += '\n'.repeat(gapSpacers + 1);
      }
    }

    if (Schema) {
      Schema.assertCleanMarkdownForDisk(out);
    }
    return out;
  }

  function serializeInlineDomNode(node) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return (node.nodeValue || '').replace(/\u00A0/g, ' ');
    }
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    if (node.classList && node.classList.contains('note-check-box')) return '';

    const inner = Array.from(node.childNodes || []).map(serializeInlineDomNode).join('');
    if (tag === 'strong' || tag === 'b') return inner ? `**${inner}**` : '';
    if (tag === 'em' || tag === 'i') return inner ? `*${inner}*` : '';
    if (tag === 'del' || tag === 's' || tag === 'strike') return inner ? `~~${inner}~~` : '';
    if (tag === 'u') return inner ? `<u>${inner}</u>` : '';
    if (tag === 'code') {
      const raw = node.textContent || '';
      return raw ? `\`${raw.replace(/`/g, '')}\`` : '';
    }
    if (tag === 'a') {
      const href = node.getAttribute('href') || '';
      if (Schema && !Schema.isSafeLinkUrl(href)) return inner;
      return `[${inner || href}](${href})`;
    }
    if (tag === 'span') {
      const fg = (node.getAttribute('data-fg') || '').trim().toLowerCase();
      if (fg && Schema && Schema.FG_TOKENS.includes(fg) && inner) {
        return `<span data-fg="${fg}">${inner}</span>`;
      }
      return inner;
    }
    if (tag === 'mark') {
      const bg = (node.getAttribute('data-bg') || 'yellow').trim().toLowerCase();
      const safeBg = Schema && Schema.BG_TOKENS.includes(bg) ? bg : 'yellow';
      return inner ? `<mark data-bg="${safeBg}">${inner}</mark>` : '';
    }
    return inner;
  }

  function cleanInlineMd(str) {
    return String(str || '').replace(/\n+$/, '');
  }

  /**
   * Serialize a live browser editor DOM root back to clean GitHub-Flavored Markdown.
   * Omits synthetic data-guardian="true" spacers and .is-uploading placeholders.
   */
  function serializeDomToMarkdown(pageTitle, rootEl) {
    if (!rootEl) return serializeBlocksArrayToMarkdown(pageTitle, [{ kind: 'spacer' }]);

    const blocks = [];
    for (const child of Array.from(rootEl.childNodes || [])) {
      if (child.nodeType === 3) {
        const txt = (child.nodeValue || '').trim();
        if (txt) blocks.push({ kind: 'p', text: txt });
        continue;
      }
      if (child.nodeType !== 1) continue;

      // Omit synthetic guardian spacers and in-flight upload placeholders
      if (child.getAttribute('data-guardian') === 'true') continue;
      if (child.classList && child.classList.contains('is-uploading')) continue;

      const tag = child.tagName.toLowerCase();

      if (tag === 'hr') {
        blocks.push({ kind: 'hr' });
        continue;
      }

      if (child.classList && child.classList.contains('note-code-island')) {
        const selectEl = child.querySelector('select.code-lang-select');
        const taEl = child.querySelector('textarea.code-block-textarea');
        const lang = selectEl ? selectEl.value : (child.getAttribute('data-lang') || 'bash');
        const code = taEl ? taEl.value : (child.getAttribute('data-code') || '');
        blocks.push({ kind: 'code', lang, code });
        continue;
      }

      if (child.classList && child.classList.contains('note-table-island')) {
        const tableEl = child.querySelector('table');
        let rows = null;
        if (tableEl) {
          rows = Array.from(tableEl.querySelectorAll('tr')).map((tr) =>
            Array.from(tr.querySelectorAll('th, td')).map((cell) => (cell.textContent || '').replace(/\u00A0/g, ' ').trim())
          );
        } else if (child.getAttribute('data-table-json')) {
          try { rows = JSON.parse(child.getAttribute('data-table-json')); } catch (_) {}
        }
        const rawCols = (child.getAttribute('data-col-widths') || '').trim();
        const colWidths = rawCols
          ? rawCols.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => Number.isFinite(n) && n >= 40)
          : null;
        const rawTw = parseInt(child.getAttribute('data-table-width') || '', 10);
        const tableWidth = Number.isFinite(rawTw) && rawTw >= 200 ? rawTw : null;
        if (rows && rows.length > 0) {
          blocks.push({ kind: 'table', rows, colWidths: colWidths && colWidths.length ? colWidths : null, tableWidth });
        }
        continue;
      }

      if (tag === 'figure' || (child.classList && child.classList.contains('note-image-island'))) {
        const img = child.querySelector('img');
        if (!img) continue;
        // Strictly read data-asset-src (never img.src)
        const rawAsset = img.getAttribute('data-asset-src') || '';
        const normAsset = Schema ? Schema.normalizeAssetPath(rawAsset) : rawAsset;
        if (!normAsset) continue;
        const capEl = child.querySelector('figcaption');
        const alt = (capEl && capEl.textContent.trim()) || img.getAttribute('alt') || 'image';
        blocks.push({
          kind: 'image',
          src: normAsset,
          alt,
          align: child.getAttribute('data-align') || 'center',
          width: img.getAttribute('width') || null,
          dataW: img.getAttribute('data-w') || null,
          dataH: img.getAttribute('data-h') || null
        });
        continue;
      }

      if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
        const t = cleanInlineMd(Array.from(child.childNodes).map(serializeInlineDomNode).join(''));
        blocks.push({ kind: tag, text: t });
        continue;
      }

      if (tag === 'blockquote') {
        const t = cleanInlineMd(Array.from(child.childNodes).map(serializeInlineDomNode).join(''));
        blocks.push({ kind: 'blockquote', text: t });
        continue;
      }

      if (tag === 'ul' || tag === 'ol') {
        const extractDomList = (listEl) => {
          const lTag = listEl.tagName.toLowerCase();
          const kind = (lTag === 'ul' && listEl.classList && listEl.classList.contains('note-checklist'))
            ? 'checklist'
            : (lTag === 'ol' ? 'ol' : 'ul');
          const startAttr = lTag === 'ol' ? parseInt(listEl.getAttribute('start') || '1', 10) : 1;
          const start = Number.isFinite(startAttr) && startAttr >= 1 ? startAttr : 1;
          const items = [];
          for (const li of Array.from(listEl.children || [])) {
            if (!li.tagName || li.tagName.toLowerCase() !== 'li') continue;
            const inlineParts = [];
            const childLists = [];
            for (const n of Array.from(li.childNodes || [])) {
              if (n.nodeType === 1 && (n.tagName.toLowerCase() === 'ul' || n.tagName.toLowerCase() === 'ol')) {
                const sub = extractDomList(n);
                if (sub && sub.items.length > 0) childLists.push(sub);
              } else {
                inlineParts.push(serializeInlineDomNode(n));
              }
            }
            items.push({
              checked: li.getAttribute('data-checked') === 'true',
              text: cleanInlineMd(inlineParts.join('')),
              children: childLists
            });
          }
          return { kind, start, items };
        };
        const listTree = extractDomList(child);
        if (listTree.items.length > 0) blocks.push(listTree);
        continue;
      }

      if (tag === 'p' || tag === 'div') {
        const t = cleanInlineMd(Array.from(child.childNodes).map(serializeInlineDomNode).join(''));
        if (t === '') {
          blocks.push({ kind: 'spacer' });
        } else {
          blocks.push({ kind: 'p', text: t });
        }
      }
    }

    return serializeBlocksArrayToMarkdown(pageTitle, blocks);
  }

  /**
   * Pure-JS canonical HTML -> Markdown serializer (runs cleanly in Node vm without DOM).
   */
  function inlineCanonicalHtmlToMd(fragment) {
    let s = String(fragment || '');
    s = s.replace(/<span\b[^>]*class="[^"]*note-check-box[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => `\`${unescapeHtml(inner).replace(/`/g, '')}\``);
    s = s.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
      const decHref = unescapeHtml(href);
      const label = inlineCanonicalHtmlToMd(inner);
      if (Schema && !Schema.isSafeLinkUrl(decHref)) return label;
      return `[${label || decHref}](${decHref})`;
    });
    s = s.replace(/<strong\b[^>]*>([\s\S]*?)<\/strong>/gi, (_, inner) => {
      const t = inlineCanonicalHtmlToMd(inner);
      return t ? `**${t}**` : '';
    });
    s = s.replace(/<em\b[^>]*>([\s\S]*?)<\/em>/gi, (_, inner) => {
      const t = inlineCanonicalHtmlToMd(inner);
      return t ? `*${t}*` : '';
    });
    s = s.replace(/<del\b[^>]*>([\s\S]*?)<\/del>/gi, (_, inner) => {
      const t = inlineCanonicalHtmlToMd(inner);
      return t ? `~~${t}~~` : '';
    });
    s = s.replace(/<u\b[^>]*>([\s\S]*?)<\/u>/gi, (_, inner) => {
      const t = inlineCanonicalHtmlToMd(inner);
      return t ? `<u>${t}</u>` : '';
    });
    s = s.replace(/<span\b[^>]*data-fg="([^"]+)"[^>]*>([\s\S]*?)<\/span>/gi, (_, fg, inner) => {
      const t = inlineCanonicalHtmlToMd(inner);
      return (t && Schema && Schema.FG_TOKENS.includes(fg)) ? `<span data-fg="${fg}">${t}</span>` : t;
    });
    s = s.replace(/<mark\b[^>]*data-bg="([^"]+)"[^>]*>([\s\S]*?)<\/mark>/gi, (_, bg, inner) => {
      const t = inlineCanonicalHtmlToMd(inner);
      const safeBg = Schema && Schema.BG_TOKENS.includes(bg) ? bg : 'yellow';
      return t ? `<mark data-bg="${safeBg}">${t}</mark>` : '';
    });
    // Strip any leftover non-semantic tags (preserving our allowed semantic tags)
    s = s.replace(/<(?!\/?(?:span\b|mark\b|u\b))[^>]+>/gi, '');
    return cleanInlineMd(unescapeHtml(s));
  }

  /**
   * Balanced top-level HTML element scanner (handles nested <ul>/<ol>/<li> cleanly without DOM).
   */
  function scanBalancedElements(html, allowedTags) {
    const src = String(html || '');
    const results = [];
    let pos = 0;
    const tagRe = /<(\/?)([a-zA-Z0-9]+)\b([^>]*)>/g;

    while (pos < src.length) {
      tagRe.lastIndex = pos;
      const m = tagRe.exec(src);
      if (!m) break;
      const isClose = m[1] === '/';
      const tag = m[2].toLowerCase();
      const attrs = m[3] || '';
      if (isClose) {
        pos = tagRe.lastIndex;
        continue;
      }
      if (tag === 'hr') {
        if (allowedTags.has('hr')) results.push({ tag: 'hr', attrs, inner: '' });
        pos = tagRe.lastIndex;
        continue;
      }
      if (!allowedTags.has(tag)) {
        pos = tagRe.lastIndex;
        continue;
      }
      // Find matching closing tag accounting for same-tag nesting
      const contentStart = tagRe.lastIndex;
      let depth = 1;
      let innerEnd = src.length;
      let scanPos = contentStart;
      const nestedRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, 'gi');
      nestedRe.lastIndex = scanPos;
      let nm;
      while ((nm = nestedRe.exec(src)) !== null) {
        if (nm[1] === '/') {
          depth -= 1;
          if (depth === 0) {
            innerEnd = nm.index;
            scanPos = nestedRe.lastIndex;
            break;
          }
        } else if (!/\/\s*>$/.test(nm[0])) {
          depth += 1;
        }
      }
      results.push({ tag, attrs, inner: src.slice(contentStart, innerEnd) });
      pos = depth === 0 ? scanPos : src.length;
    }
    return results;
  }

  function parseCanonicalListHtml(tag, attrs, inner) {
    const kind = (tag === 'ul' && /\bnote-checklist\b/i.test(attrs))
      ? 'checklist'
      : (tag === 'ol' ? 'ol' : 'ul');
    const startM = tag === 'ol' ? attrs.match(/\bstart="(\d+)"/i) : null;
    const start = startM ? Math.max(1, parseInt(startM[1], 10)) : 1;
    const liNodes = scanBalancedElements(inner, new Set(['li']));
    const items = liNodes.map((li) => {
      const checked = /\bdata-checked="true"/i.test(li.attrs);
      const subLists = scanBalancedElements(li.inner, new Set(['ul', 'ol']));
      let inlinePart = li.inner;
      const firstSubIdx = li.inner.search(/<(?:ul|ol)\b/i);
      if (firstSubIdx >= 0) inlinePart = li.inner.slice(0, firstSubIdx);
      const children = subLists
        .map((sub) => parseCanonicalListHtml(sub.tag, sub.attrs, sub.inner))
        .filter((c) => c.items.length > 0);
      return {
        checked,
        text: inlineCanonicalHtmlToMd(inlinePart),
        children
      };
    });
    return { kind, start, items };
  }

  function serializeCanonicalHtmlToMarkdown(pageTitle, canonicalHtml) {
    const blocks = [];
    const topNodes = scanBalancedElements(
      canonicalHtml,
      new Set(['p', 'h1', 'h2', 'h3', 'blockquote', 'ul', 'ol', 'figure', 'div', 'hr'])
    );

    for (const node of topNodes) {
      const { tag, attrs, inner } = node;
      if (tag === 'hr') {
        blocks.push({ kind: 'hr' });
        continue;
      }

      if (/data-guardian\s*=\s*["']true["']/i.test(attrs)) continue;
      if (/class\s*=\s*["'][^"']*\bis-uploading\b/i.test(attrs)) continue;

      if (tag === 'div' && /\bnote-code-island\b/i.test(attrs)) {
        const langM = attrs.match(/\bdata-lang="([^"]*)"/i);
        const codeM = attrs.match(/\bdata-code="([^"]*)"/i);
        blocks.push({
          kind: 'code',
          lang: langM ? unescapeHtml(langM[1]) : 'bash',
          code: codeM ? unescapeHtml(codeM[1]) : ''
        });
        continue;
      }

      if (tag === 'div' && /\bnote-table-island\b/i.test(attrs)) {
        const tblM = attrs.match(/\bdata-table-json="([^"]*)"/i);
        const colsM = attrs.match(/\bdata-col-widths="([^"]*)"/i);
        const twM = attrs.match(/\bdata-table-width="(\d+)"/i);
        if (tblM) {
          try {
            const colWidths = colsM
              ? colsM[1].split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => Number.isFinite(n) && n >= 40)
              : null;
            const tableWidth = twM ? parseInt(twM[1], 10) : null;
            blocks.push({
              kind: 'table',
              rows: JSON.parse(unescapeHtml(tblM[1])),
              colWidths: colWidths && colWidths.length ? colWidths : null,
              tableWidth: Number.isFinite(tableWidth) && tableWidth >= 200 ? tableWidth : null
            });
          } catch (_) {}
        }
        continue;
      }

      if (tag === 'figure') {
        const imgM = inner.match(/<img\b([^>]*)>/i);
        if (!imgM) continue;
        const imgAttrs = imgM[1];
        const getA = (k) => {
          const am = imgAttrs.match(new RegExp(`\\b${k}="([^"]*)"`, 'i'));
          return am ? unescapeHtml(am[1]) : '';
        };
        const rawAsset = getA('data-asset-src');
        if (!rawAsset) continue;
        const alignM = attrs.match(/\bdata-align="([^"]*)"/i);
        blocks.push({
          kind: 'image',
          src: rawAsset,
          alt: getA('alt') || 'image',
          align: alignM ? alignM[1] : 'center',
          width: getA('width') || null,
          dataW: getA('data-w') || null,
          dataH: getA('data-h') || null
        });
        continue;
      }

      if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
        blocks.push({ kind: tag, text: inlineCanonicalHtmlToMd(inner) });
        continue;
      }

      if (tag === 'blockquote') {
        blocks.push({ kind: 'blockquote', text: inlineCanonicalHtmlToMd(inner) });
        continue;
      }

      if (tag === 'ul' || tag === 'ol') {
        const listTree = parseCanonicalListHtml(tag, attrs, inner);
        if (listTree.items.length > 0) blocks.push(listTree);
        continue;
      }

      if (tag === 'p') {
        const t = inlineCanonicalHtmlToMd(inner);
        blocks.push(t === '' ? { kind: 'spacer' } : { kind: 'p', text: t });
      }
    }

    return serializeBlocksArrayToMarkdown(pageTitle, blocks);
  }

  // --------------------------------------------------------------------------
  // Pure Clipboard Intent Classifier (Excel Table vs Multi-Image vs HTML vs Plain)
  // --------------------------------------------------------------------------

  function extractSpreadsheetTableRows(html) {
    const raw = String(html || '');
    const tableMatch = raw.match(/<table\b([^>]*)>([\s\S]*?)<\/table>/i);
    if (!tableMatch) return null;

    const tableAttrs = tableMatch[1] || '';
    const tableBody = tableMatch[2] || '';

    // Reject Outlook / email layout tables and nested tables
    if (/role\s*=\s*["']presentation["']/i.test(tableAttrs)) return null;
    if (/mso-table-lspace|mso-table-rspace/i.test(tableAttrs)) return null;
    if (/<table\b/i.test(tableBody)) return null;

    const rows = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trM;
    while ((trM = trRe.exec(tableBody)) !== null) {
      const cells = [];
      const cellRe = /<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi;
      let cM;
      while ((cM = cellRe.exec(trM[1])) !== null) {
        const text = unescapeHtml(cM[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''))
          .replace(/\s+/g, ' ')
          .trim();
        cells.push(text);
      }
      if (cells.length > 0) rows.push(cells);
    }

    if (rows.length === 0) return null;
    const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
    if (maxCols < 2 && rows.length < 2) return null;

    const nonEmptyCells = rows.flat().filter((c) => c.length > 0).length;
    if (nonEmptyCells === 0) return null;

    const isExplicitSpreadsheet =
      /urn:schemas-microsoft-com:office:excel|ProgId["']?\s*content=["']?Excel\.Sheet|data-sheets-value|google-sheets-html-origin|x:str|x:num/i.test(raw);
    const hasOnlyTableContent =
      raw
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<style\b[\s\S]*?<\/style>/gi, '')
        .replace(/<table\b[\s\S]*?<\/table>/gi, '')
        .replace(/<[^>]+>/g, '')
        .trim().length === 0;

    if (!isExplicitSpreadsheet && !(hasOnlyTableContent && maxCols >= 2 && rows.length >= 2)) {
      return null;
    }

    return rows.map((r) => {
      const padded = [...r];
      while (padded.length < maxCols) padded.push('');
      return padded;
    });
  }

  function classifyClipboardIntent({ html = '', plainText = '', imageFiles = [] } = {}) {
    const rawHtml = String(html || '');
    const rawText = String(plainText || '');
    const files = Array.isArray(imageFiles) ? imageFiles.filter(Boolean) : [];

    // 1. Excel / Calc / Sheets data table takes priority over Excel's fallback image/png
    if (rawHtml) {
      const rows = extractSpreadsheetTableRows(rawHtml);
      if (rows) {
        return { kind: 'excel-table', rows };
      }
    }

    // 2. Multi-image paste (Snipping Tool, browser Copy Image, multi-file image paste)
    if (files.length > 0) {
      return { kind: 'images', files };
    }

    // 3. Rich HTML paste (web pages, OneNote, Word, Outlook)
    if (rawHtml && /<(?:p|div|h[1-6]|ul|ol|li|strong|b|em|i|u|mark|span|a|img|blockquote|pre|code|table)\b/i.test(rawHtml)) {
      return { kind: 'rich-html', html: rawHtml, plainText: rawText };
    }

    // 4. Plain text fallback (Notepad, terminals, VS Code)
    return { kind: 'plain-text', text: normalizeClipboardText(rawText) };
  }

  window.NotesCodec = Object.freeze({
    normalizeClipboardText,
    renderInlineHtml,
    buildImageFigureHtml,
    buildCodeIslandHtml,
    buildTableIslandHtml,
    parseMarkdownToCanonicalHtml,
    parsePastedPlainTextToHtml,
    serializeDomToMarkdown,
    serializeCanonicalHtmlToMarkdown,
    classifyClipboardIntent
  });
})();
