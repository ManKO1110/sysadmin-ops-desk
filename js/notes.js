(() => {
  'use strict';

  const MODULE_ID = 'notes';
  const AUTO_SAVE_DELAY_MS = 450;
  const CODE_LANGS = ['bash', 'yaml', 'nginx', 'json', 'sql', 'python', 'powershell', 'dockerfile', 'javascript', 'text'];

  const SLASH_ITEMS = [
    { type: 'paragraph', icon: 'Aa', label: 'Text', desc: 'Plain paragraph block', keywords: 'text paragraph p' },
    { type: 'h1', icon: 'H1', label: 'Heading 1', desc: 'Large section heading', keywords: 'h1 heading title' },
    { type: 'h2', icon: 'H2', label: 'Heading 2', desc: 'Medium section heading', keywords: 'h2 heading subtitle' },
    { type: 'h3', icon: 'H3', label: 'Heading 3', desc: 'Small section heading', keywords: 'h3 heading' },
    { type: 'todo', icon: '[ ]', label: 'To-do list', desc: 'Track checklist items', keywords: 'todo checkbox task check' },
    { type: 'bullet', icon: '•', label: 'Bulleted list', desc: 'Simple bullet list', keywords: 'bullet list ul' },
    { type: 'numbered', icon: '1.', label: 'Numbered list', desc: 'Ordered numbered list', keywords: 'numbered ordered list ol' },
    { type: 'code', icon: '</>', label: 'Code block', desc: 'Snippet with copy button', keywords: 'code snippet bash terminal' },
    { type: 'quote', icon: '❝', label: 'Quote / Callout', desc: 'Highlight a note or warning', keywords: 'quote callout note blockquote' },
    { type: 'table', icon: '⊞', label: 'Table', desc: 'Editable Markdown pipe table', keywords: 'table grid matrix' },
    { type: 'divider', icon: '—', label: 'Divider', desc: 'Horizontal section rule', keywords: 'divider hr line separator' }
  ];

  let blockSeq = 1;
  function nextBlockId() {
    blockSeq += 1;
    return `blk_${Date.now().toString(36)}_${blockSeq}`;
  }

  function createBlock(type = 'paragraph', extra = {}) {
    const base = { id: nextBlockId(), type };
    if (type === 'todo') return { ...base, checked: false, text: '', ...extra };
    if (type === 'code') return { ...base, lang: 'bash', code: '', ...extra };
    if (type === 'image') return { ...base, alt: 'image', src: '', ...extra };
    if (type === 'divider') return base;
    if (type === 'table') {
      return {
        ...base,
        rows: extra.rows || [
          ['Column 1', 'Column 2'],
          ['', '']
        ]
      };
    }
    return { ...base, text: '', ...extra };
  }

  function isSpacerBlock(block) {
    return Boolean(block && block.type === 'paragraph' && String(block.text || '') === '');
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
    const splitRow = (row) =>
      row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    const header = splitRow(lines[startIdx]);
    const rows = [header];
    let i = startIdx + 2;
    while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
      const cells = splitRow(lines[i]);
      while (cells.length < header.length) cells.push('');
      rows.push(cells.slice(0, header.length));
      i += 1;
    }
    return { block: createBlock('table', { rows }), nextIndex: i };
  }

  /**
   * Parse standard Markdown (.md) into a Notion pageTitle + array of blocks,
   * preserving intentional blank spacing lines ("alternate/empty lines") across save/reload.
   */
  function parseMarkdownToDocument(mdText) {
    const norm = String(mdText ?? '').replace(/\uFEFF/g, '').replace(/\r\n?/g, '\n');

    if (norm === '' || norm === '\n') {
      return { pageTitle: '', blocks: [createBlock('paragraph')] };
    }
    if (/^\n+$/.test(norm)) {
      return {
        pageTitle: '',
        blocks: Array.from({ length: norm.length }, () => createBlock('paragraph'))
      };
    }

    // Strip at most one POSIX EOF newline so trailing blank lines remain countable
    const body = norm.replace(/\n$/, '');
    const lines = body.split('\n');
    let i = 0;
    let pageTitle = '';
    const blocks = [];

    // Promote leading "# Title" on line 0 into Notion page header title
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
          for (let k = 0; k < emptyCount; k += 1) {
            blocks.push(createBlock('paragraph'));
          }
          return { pageTitle, blocks };
        }
        // Standard separator after # Title is 1 blank line; extra blank lines become spacer blocks
        const extraSpacers = Math.max(0, bCount - 1);
        for (let k = 0; k < extraSpacers; k += 1) {
          blocks.push(createBlock('paragraph'));
        }
      } else {
        // Leading blank lines when there is no # Title on line 0
        let leadingBlanks = 0;
        while (i < lines.length && lines[i].trim() === '') {
          leadingBlanks += 1;
          i += 1;
        }
        // If file had accidental blank line(s) before a leading "# Title" and no blocks yet, promote title cleanly
        if (i < lines.length && leadingBlanks === 1 && /^#\s+(.+)$/.test(lines[i])) {
          pageTitle = lines[i].match(/^#\s+(.+)$/)[1].trim();
          i += 1;
          let afterTitleBlanks = 0;
          while (i < lines.length && lines[i].trim() === '') {
            afterTitleBlanks += 1;
            i += 1;
          }
          const extra = i === lines.length ? Math.max(1, afterTitleBlanks) : Math.max(0, afterTitleBlanks - 1);
          for (let k = 0; k < extra; k += 1) {
            blocks.push(createBlock('paragraph'));
          }
        } else {
          for (let k = 0; k < leadingBlanks; k += 1) {
            blocks.push(createBlock('paragraph'));
          }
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
        // Between two content blocks, 1 blank line is normal Markdown separation;
        // each extra blank line (or trailing blank lines at EOF) is an intentional empty line block.
        const spacerCount = i < lines.length ? Math.max(0, bCount - 1) : bCount;
        for (let k = 0; k < spacerCount; k += 1) {
          blocks.push(createBlock('paragraph'));
        }
        continue;
      }

      if (isStandaloneBreakMarker(trimmed)) {
        blocks.push(createBlock('paragraph'));
        i += 1;
        continue;
      }

      // Fenced code block (supports 3+ dynamic backtick fences)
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
        blocks.push(createBlock('code', { lang, code: codeLines.join('\n') }));
        continue;
      }

      // Divider
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(trimmed)) {
        blocks.push(createBlock('divider'));
        i += 1;
        continue;
      }

      // Headings
      const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (hMatch) {
        const lvl = Math.min(3, hMatch[1].length);
        blocks.push(createBlock(`h${lvl}`, { text: hMatch[2] }));
        i += 1;
        continue;
      }

      // Standalone image block
      const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/);
      if (imgMatch) {
        blocks.push(createBlock('image', { alt: imgMatch[1] || 'image', src: imgMatch[2] }));
        i += 1;
        continue;
      }

      // Pipe Table
      if (isPipeTableStart(lines, i)) {
        const parsedTable = parsePipeTable(lines, i);
        blocks.push(parsedTable.block);
        i = parsedTable.nextIndex;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        blocks.push(createBlock('quote', { text: qLines.join('\n') }));
        continue;
      }

      // Task checkbox
      const todoMatch = line.match(/^\s*[-*+]\s+\[([ xX])\]\s*(.*)$/);
      if (todoMatch) {
        blocks.push(createBlock('todo', {
          checked: todoMatch[1].toLowerCase() === 'x',
          text: todoMatch[2]
        }));
        i += 1;
        continue;
      }

      // Bullet list item
      const bulletMatch = line.match(/^\s*[-*+]\s+(.*)$/);
      if (bulletMatch) {
        blocks.push(createBlock('bullet', { text: bulletMatch[1] }));
        i += 1;
        continue;
      }

      // Numbered list item
      const numMatch = line.match(/^\s*\d+\.\s+(.*)$/);
      if (numMatch) {
        blocks.push(createBlock('numbered', { text: numMatch[1] }));
        i += 1;
        continue;
      }

      // Paragraph (accumulate soft-wrapped lines until blank line or block syntax)
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !isStandaloneBreakMarker(lines[i].trim()) &&
        !/^`{3,}/.test(lines[i]) &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^>\s?/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !/^(\*{3,}|-{3,}|_{3,})\s*$/.test(lines[i].trim()) &&
        !/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/.test(lines[i].trim()) &&
        !isPipeTableStart(lines, i)
      ) {
        pLines.push(lines[i]);
        i += 1;
      }
      blocks.push(createBlock('paragraph', { text: pLines.join('\n') }));
    }

    if (blocks.length === 0) {
      blocks.push(createBlock('paragraph'));
    }

    return { pageTitle, blocks };
  }

  /**
   * Normalize raw clipboard text copied from Notepad / terminals / browsers / Office.
   */
  function normalizeClipboardText(rawText) {
    return String(rawText ?? '')
      .replace(/\uFEFF/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00A0/g, ' ')
      .replace(/\t/g, '  ');
  }

  /**
   * Parse multi-line clipboard text pasted into the Notion block canvas.
   * Preserves line-by-line Notepad layout and blank lines 1:1 without mutating on save/reload.
   */
  function parsePastedTextToBlocks(rawText) {
    let norm = normalizeClipboardText(rawText);
    if (!norm) return [createBlock('paragraph', { text: '' })];

    // If clipboard ends with a single trailing newline (e.g. copying whole lines from terminal/editor),
    // strip that one newline so we don't append an unintended extra blank block.
    if (norm.endsWith('\n') && !norm.endsWith('\n\n')) {
      norm = norm.slice(0, -1);
    }

    const lines = norm.split('\n');
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (trimmed === '' || isStandaloneBreakMarker(trimmed)) {
        blocks.push(createBlock('paragraph', { text: '' }));
        i += 1;
        continue;
      }

      // Fenced code block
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
        blocks.push(createBlock('code', { lang, code: codeLines.join('\n') }));
        continue;
      }

      // Pipe table
      if (isPipeTableStart(lines, i)) {
        const parsedTable = parsePipeTable(lines, i);
        blocks.push(parsedTable.block);
        i = parsedTable.nextIndex;
        continue;
      }

      // Divider
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(trimmed)) {
        blocks.push(createBlock('divider'));
        i += 1;
        continue;
      }

      // Headings
      const hMatch = line.match(/^(#{1,6})\s+(.+)$/);
      if (hMatch) {
        const lvl = Math.min(3, hMatch[1].length);
        blocks.push(createBlock(`h${lvl}`, { text: hMatch[2] }));
        i += 1;
        continue;
      }

      // Standalone image
      const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/);
      if (imgMatch) {
        blocks.push(createBlock('image', { alt: imgMatch[1] || 'image', src: imgMatch[2] }));
        i += 1;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        blocks.push(createBlock('quote', { text: qLines.join('\n') }));
        continue;
      }

      // Todo checkbox (supports "- [ ] task" and "[ ] task")
      const todoMatch = line.match(/^\s*(?:[-*+•]\s+)?\[([ xX])\]\s+(.*)$/);
      if (todoMatch) {
        blocks.push(createBlock('todo', {
          checked: todoMatch[1].toLowerCase() === 'x',
          text: todoMatch[2]
        }));
        i += 1;
        continue;
      }

      // Bullet list item (supports -, *, +, and Unicode •)
      const bulletMatch = line.match(/^\s*[-*+•]\s+(.*)$/);
      if (bulletMatch) {
        blocks.push(createBlock('bullet', { text: bulletMatch[1] }));
        i += 1;
        continue;
      }

      // Numbered list item
      const numMatch = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (numMatch) {
        blocks.push(createBlock('numbered', { text: numMatch[1] }));
        i += 1;
        continue;
      }

      // Plain single line -> its own clean paragraph block
      blocks.push(createBlock('paragraph', { text: line }));
      i += 1;
    }

    return blocks.length > 0 ? blocks : [createBlock('paragraph', { text: '' })];
  }

  /**
   * Serialize Notion pageTitle + blocks back to clean GitHub-Flavored Markdown,
   * preserving intentional empty paragraph blocks as extra blank lines.
   */
  function serializeDocumentToMarkdown(pageTitle, blocks) {
    const safeBlocks = Array.isArray(blocks) && blocks.length > 0 ? blocks : [createBlock('paragraph')];
    const cleanTitle = String(pageTitle || '').trim();
    const hasContentBlock = safeBlocks.some((b) => !isSpacerBlock(b));

    if (!hasContentBlock) {
      const spacerCount = Math.max(1, safeBlocks.length);
      if (!cleanTitle) {
        return '\n'.repeat(spacerCount);
      }
      return spacerCount === 1
        ? `# ${cleanTitle}\n`
        : `# ${cleanTitle}${'\n'.repeat(spacerCount + 1)}`;
    }

    // Compute numbered list labels across all blocks (spacers reset numbering)
    let numCounter = 0;
    let prevType = null;
    const renderContentBlock = (b) => {
      let rendered = '';
      if (b.type === 'numbered') {
        numCounter = prevType === 'numbered' ? numCounter + 1 : 1;
      } else {
        numCounter = 0;
      }

      switch (b.type) {
        case 'h1': rendered = `# ${b.text || ''}`; break;
        case 'h2': rendered = `## ${b.text || ''}`; break;
        case 'h3': rendered = `### ${b.text || ''}`; break;
        case 'todo': rendered = `- [${b.checked ? 'x' : ' '}] ${b.text || ''}`; break;
        case 'bullet': rendered = `- ${b.text || ''}`; break;
        case 'numbered': rendered = `${numCounter}. ${b.text || ''}`; break;
        case 'quote': {
          rendered = String(b.text || '')
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n');
          break;
        }
        case 'code': {
          const lang = (b.lang || 'text').trim();
          const rawCode = String(b.code || '');
          const tickMatches = rawCode.match(/`+/g) || [];
          const maxTicks = tickMatches.reduce((m, t) => Math.max(m, t.length), 2);
          const fence = '`'.repeat(Math.max(3, maxTicks + 1));
          rendered = `${fence}${lang}\n${rawCode}\n${fence}`;
          break;
        }
        case 'divider': rendered = '---'; break;
        case 'image': rendered = `![${b.alt || 'image'}](${b.src || ''})`; break;
        case 'table': {
          const rows = b.rows && b.rows.length ? b.rows : [['Col 1', 'Col 2']];
          const cols = rows[0].length || 1;
          const fmtRow = (r) =>
            `| ${Array.from({ length: cols }, (_, c) => String(r[c] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`;
          const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
          rendered = [fmtRow(rows[0]), sep, ...rows.slice(1).map(fmtRow)].join('\n');
          break;
        }
        default:
          rendered = b.text || '';
          break;
      }
      return rendered;
    };

    const isListLike = (t) => t === 'bullet' || t === 'numbered' || t === 'todo';
    let idx = 0;
    let leadingSpacers = 0;
    while (idx < safeBlocks.length && isSpacerBlock(safeBlocks[idx])) {
      leadingSpacers += 1;
      idx += 1;
      prevType = 'spacer';
    }

    let out = '';
    if (cleanTitle) {
      out += `# ${cleanTitle}${'\n'.repeat(leadingSpacers + 2)}`;
    } else if (leadingSpacers > 0) {
      out += '\n'.repeat(leadingSpacers);
    }

    while (idx < safeBlocks.length) {
      const contentBlock = safeBlocks[idx];
      out += renderContentBlock(contentBlock);
      prevType = contentBlock.type;
      idx += 1;

      let gapSpacers = 0;
      while (idx < safeBlocks.length && isSpacerBlock(safeBlocks[idx])) {
        gapSpacers += 1;
        idx += 1;
      }
      if (gapSpacers > 0) {
        prevType = 'spacer';
      }

      if (idx < safeBlocks.length) {
        const nextBlock = safeBlocks[idx];
        if (gapSpacers === 0 && isListLike(contentBlock.type) && contentBlock.type === nextBlock.type) {
          out += '\n';
        } else {
          out += '\n'.repeat(gapSpacers + 2);
        }
      } else {
        out += '\n'.repeat(gapSpacers + 1);
      }
    }

    return out;
  }

  /**
   * Render inline Markdown (bold, italic, inline code, strike, links) safely
   * without corrupting file globs (*.log), Cron expressions (* * * * *), or snake_case__identifiers.
   */
  function renderInlineHtml(text, escapeHtml) {
    const raw = String(text || '');
    if (!raw) return '';

    const inlineCodes = [];
    let s = raw.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = inlineCodes.length;
      inlineCodes.push(`<code class="inline-code">${escapeHtml(code)}</code>`);
      return `@@INLINECODE_${idx}@@`;
    });

    s = escapeHtml(s);

    const inlineLinks = [];
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
      const decodedHref = href.replace(/&amp;/g, '&');
      if (/^(https?:\/\/|mailto:|ssh:\/\/)/i.test(decodedHref)) {
        const idx = inlineLinks.length;
        inlineLinks.push(`<a href="${escapeHtml(decodedHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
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
    s = s.replace(/@@INLINECODE_(\d+)@@/g, (_, idx) => inlineCodes[Number(idx)] || '');
    return s;
  }

  window.NotesMarkdown = {
    parseMarkdownToDocument,
    serializeDocumentToMarkdown,
    parsePastedTextToBlocks,
    normalizeClipboardText,
    renderInlineHtml
  };

  function autoResizeTextarea(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 26)}px`;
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
      this._folders = [];
      this._collapsedFolders = new Set();
      this._dragNotePath = null;
      this._activeFilename = null;
      this._pageTitle = '';
      this._blocks = [];
      this._mode = 'blocks'; // 'blocks' | 'raw'
      this._dirty = false;
      this._saveTimer = null;
      this._searchQuery = '';
      this._focusedBlockId = null;
      this._dragBlockId = null;
      this._popoverEl = null;
      this._formatBarEl = null;
      this._slashState = null;

      this._onDocMouseDown = (e) => {
        if (this._popoverEl && !this._popoverEl.contains(e.target)) {
          this.closePopover();
        }
        if (this._formatBarEl && !this._formatBarEl.contains(e.target)) {
          this.hideFormatBar();
        }
      };
      this._onDocKeyDown = (e) => {
        if (!this._slashState || !this._popoverEl) return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          this.moveSlashSelection(1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          this.moveSlashSelection(-1);
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          this.applyActiveSlashItem();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.closePopover();
        }
      };

      document.addEventListener('mousedown', this._onDocMouseDown);
      document.addEventListener('keydown', this._onDocKeyDown, true);
      ctx.onCleanup(() => {
        document.removeEventListener('mousedown', this._onDocMouseDown);
        document.removeEventListener('keydown', this._onDocKeyDown, true);
        if (this._saveTimer) {
          clearTimeout(this._saveTimer);
          this._saveTimer = null;
        }
        this.closePopover();
        this.hideFormatBar();
      });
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
        await this.renderEditorArea();
      }

      if (ctx.params && ctx.params.openNewModal) {
        this.promptNewNote();
      }
    },

    onDeactivate() {
      this.closePopover();
      this.hideFormatBar();
      Promise.resolve(this.flushEditorSave()).catch((err) => {
        console.warn('[Notes] Save on deactivate failed:', err);
      });
      if (this._ctx && this._ctx.storage) {
        this._ctx.storage.revokeAssetUrls();
      }
    },

    renderShell() {
      const { kernel } = this._ctx;
      this._container.innerHTML = `
        <div class="view-header">
          <div>
            <h1 class="view-title">Notes &amp; Runbooks</h1>
            <p class="view-subtitle">Notion-style block editor backed by portable <code>notes/*.md</code> &bull; Type <code>/</code> for blocks &bull; <code>Ctrl+V</code> to paste screenshots</p>
          </div>
          <div class="toolbar">
            <button id="notes-new-folder-btn" class="btn btn-secondary" type="button">+ New Folder</button>
            <button id="notes-new-btn" class="btn btn-primary" type="button">+ New Page</button>
          </div>
        </div>

        <div class="notes-layout">
          <aside class="notes-sidebar">
            <div class="notes-sidebar-header">
              <input id="notes-search" class="input" type="search" placeholder="Filter pages &amp; folders..." value="${kernel.escapeHtml(this._searchQuery)}">
              <div class="notes-sidebar-actions">
                <button id="notes-side-new-page" class="btn btn-xs" type="button" style="flex:1">+ Page</button>
                <button id="notes-side-new-folder" class="btn btn-xs" type="button" style="flex:1">+ Folder</button>
              </div>
            </div>
            <div id="notes-file-list" class="notes-file-list"></div>
          </aside>

          <section class="notes-workspace" id="notes-workspace">
            <div id="notes-empty" class="notes-empty-state">
              <div>Select a page from the sidebar or create a new Notion-style runbook.</div>
              <button id="notes-empty-new" class="btn btn-primary btn-sm" type="button">+ Create First Page</button>
            </div>

            <div id="notes-editor-wrap" class="hidden" style="display:flex;flex-direction:column;flex:1;min-height:0">
              <div class="notes-toolbar">
                <div class="notes-toolbar-left">
                  <span class="muted" style="font-size:12px">notes /</span>
                  <span id="notes-active-title" class="mono" style="font-weight:600"></span>
                  <button id="notes-move-btn" class="btn btn-xs" type="button" title="Move page to another folder">Move</button>
                  <button id="notes-rename-btn" class="btn btn-xs" type="button">Rename</button>
                  <button id="notes-delete-btn" class="btn btn-xs btn-danger" type="button">Delete</button>
                </div>
                <div class="notes-toolbar-right">
                  <div class="segmented-toggle" role="tablist" aria-label="Editor mode">
                    <button id="mode-blocks-btn" class="segmented-btn active" type="button">Blocks</button>
                    <button id="mode-raw-btn" class="segmented-btn" type="button">Raw .md</button>
                  </div>
                  <button id="notes-save-btn" class="btn btn-primary btn-xs" type="button">Save (Ctrl+S)</button>
                </div>
              </div>

              <!-- Notion Block Canvas -->
              <div id="notes-blocks-scroll" class="notes-canvas-scroll">
                <div class="notion-page">
                  <div class="notion-page-header">
                    <input id="notion-page-title" class="notion-page-title" type="text" placeholder="Untitled Page">
                    <div class="notion-page-meta">
                      <span id="notion-meta-stats">0 blocks</span>
                      <span>Type <code>/</code> for commands &bull; <code>#</code> <code>##</code> <code>-</code> <code>[]</code> <code>&gt;</code> <code>&#96;&#96;&#96;</code> markdown shortcuts</span>
                    </div>
                  </div>
                  <div id="notion-blocks-list" class="notion-blocks"></div>
                  <div id="notion-bottom-pad" class="notion-bottom-pad" title="Click to add block"></div>
                </div>
              </div>

              <!-- Raw Markdown Fallback View -->
              <div id="notes-raw-wrap" class="notes-raw-wrap hidden">
                <textarea id="notes-raw-textarea" class="notes-textarea" spellcheck="false" placeholder="Raw Markdown source..."></textarea>
              </div>

              <div class="notes-editor-status">
                <span id="notes-cursor-info">0 blocks &bull; 0 words</span>
                <span id="notes-dirty-info">Saved to disk</span>
              </div>
            </div>
          </section>
        </div>
      `;

      const searchEl = this._container.querySelector('#notes-search');
      searchEl.addEventListener('input', () => {
        this._searchQuery = searchEl.value;
        this.renderNoteListDom();
      });

      this._container.querySelector('#notes-new-btn').addEventListener('click', () => this.promptNewNote());
      this._container.querySelector('#notes-new-folder-btn').addEventListener('click', () => this.promptNewFolder());
      this._container.querySelector('#notes-side-new-page').addEventListener('click', () => this.promptNewNote());
      this._container.querySelector('#notes-side-new-folder').addEventListener('click', () => this.promptNewFolder());
      this._container.querySelector('#notes-empty-new').addEventListener('click', () => this.promptNewNote());
      this._container.querySelector('#notes-move-btn').addEventListener('click', () => this.promptMoveNote());
      this._container.querySelector('#notes-rename-btn').addEventListener('click', () => this.promptRenameNote());
      this._container.querySelector('#notes-delete-btn').addEventListener('click', () => this.confirmDeleteNote());
      this._container.querySelector('#notes-save-btn').addEventListener('click', () => this.flushEditorSave());

      this._container.querySelector('#mode-blocks-btn').addEventListener('click', () => this.setMode('blocks'));
      this._container.querySelector('#mode-raw-btn').addEventListener('click', () => this.setMode('raw'));

      const titleInput = this._container.querySelector('#notion-page-title');
      titleInput.addEventListener('input', () => {
        this._pageTitle = titleInput.value;
        this.markDirty();
      });
      titleInput.addEventListener('paste', (e) => {
        if (Array.from(e.clipboardData?.items || []).some((it) => it.kind === 'file' && it.type.startsWith('image/'))) {
          return;
        }
        const rawClip = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        if (!rawClip || !/\r|\n/.test(rawClip)) return;
        e.preventDefault();
        const norm = normalizeClipboardText(rawClip);
        const lines = norm.split('\n');
        const firstLine = (lines[0] || '').replace(/^#\s+/, '').trim();
        const s = titleInput.selectionStart ?? titleInput.value.length;
        const end = titleInput.selectionEnd ?? titleInput.value.length;
        titleInput.value = titleInput.value.slice(0, s) + firstLine + titleInput.value.slice(end);
        this._pageTitle = titleInput.value;

        const restText = lines.slice(1).join('\n').replace(/^\n/, '');
        if (restText.length > 0) {
          const extraBlocks = parsePastedTextToBlocks(restText);
          if (this._blocks.length === 1 && isSpacerBlock(this._blocks[0])) {
            this._blocks = extraBlocks;
          } else {
            this._blocks.unshift(...extraBlocks);
          }
          this.markDirty();
          this.renderBlocks().then(() => {
            const last = extraBlocks[extraBlocks.length - 1];
            if (last) this.focusBlock(last.id, (last.text || last.code || '').length);
          });
        } else {
          this.markDirty();
        }
      });
      titleInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (this._blocks.length === 0) {
            this._blocks.push(createBlock('paragraph'));
            this.renderBlocks();
          }
          this.focusBlock(this._blocks[0].id, 0);
        } else if (e.key === 'ArrowDown' && this._blocks.length > 0) {
          e.preventDefault();
          this.focusBlock(this._blocks[0].id, 0);
        }
      });

      // Clicking empty canvas space below blocks focuses or appends a paragraph
      this._container.querySelector('#notion-bottom-pad').addEventListener('click', () => {
        const last = this._blocks[this._blocks.length - 1];
        if (!last || last.type !== 'paragraph' || last.text !== '') {
          const b = createBlock('paragraph');
          this._blocks.push(b);
          this.renderBlocks();
          this.focusBlock(b.id, 0);
          this.markDirty();
        } else {
          this.focusBlock(last.id, last.text.length);
        }
      });

      // Raw mode listeners
      const rawTextarea = this._container.querySelector('#notes-raw-textarea');
      rawTextarea.addEventListener('input', () => {
        this.markDirty();
      });
      rawTextarea.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const start = rawTextarea.selectionStart;
          const end = rawTextarea.selectionEnd;
          rawTextarea.value = rawTextarea.value.slice(0, start) + '  ' + rawTextarea.value.slice(end);
          rawTextarea.selectionStart = start + 2;
          rawTextarea.selectionEnd = start + 2;
          this.markDirty();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          this.flushEditorSave();
        }
      });

      // Workspace-wide Ctrl+S and clipboard image paste capture
      const workspaceEl = this._container.querySelector('#notes-workspace');
      workspaceEl.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          this.flushEditorSave();
        }
      });

      workspaceEl.addEventListener('paste', async (e) => {
        if (!this._activeFilename) return;
        const items = e.clipboardData && e.clipboardData.items;
        if (!items) return;

        for (const item of items) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            e.preventDefault();
            const blob = item.getAsFile();
            if (!blob) return;
            try {
              const relPath = await this._ctx.storage.saveAsset(blob);
              if (this._mode === 'raw') {
                const start = rawTextarea.selectionStart;
                const end = rawTextarea.selectionEnd;
                const mdImg = `![image](${relPath})\n`;
                rawTextarea.value = rawTextarea.value.slice(0, start) + mdImg + rawTextarea.value.slice(end);
                rawTextarea.selectionStart = start + mdImg.length;
                rawTextarea.selectionEnd = start + mdImg.length;
                this.markDirty();
              } else {
                await this.insertImageBlock(relPath);
              }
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

    async insertImageBlock(relPath) {
      const idx = this._blocks.findIndex((b) => b.id === this._focusedBlockId);
      const imgBlock = createBlock('image', { alt: 'screenshot', src: relPath });

      if (idx >= 0 && this._blocks[idx].type === 'paragraph' && !this._blocks[idx].text.trim()) {
        this._blocks.splice(idx, 1, imgBlock, createBlock('paragraph'));
      } else if (idx >= 0) {
        this._blocks.splice(idx + 1, 0, imgBlock, createBlock('paragraph'));
      } else {
        this._blocks.push(imgBlock, createBlock('paragraph'));
      }
      this.markDirty();
      await this.renderBlocks();
    },

    async setMode(nextMode) {
      if (this._mode === nextMode) return;
      const blocksScroll = this._container.querySelector('#notes-blocks-scroll');
      const rawWrap = this._container.querySelector('#notes-raw-wrap');
      const rawTextarea = this._container.querySelector('#notes-raw-textarea');
      const btnBlocks = this._container.querySelector('#mode-blocks-btn');
      const btnRaw = this._container.querySelector('#mode-raw-btn');

      this.closePopover();
      this.hideFormatBar();

      if (nextMode === 'raw') {
        rawTextarea.value = serializeDocumentToMarkdown(this._pageTitle, this._blocks);
        this._mode = 'raw';
        blocksScroll.classList.add('hidden');
        rawWrap.classList.remove('hidden');
        btnBlocks.classList.remove('active');
        btnRaw.classList.add('active');
        rawTextarea.focus();
      } else {
        const parsed = parseMarkdownToDocument(rawTextarea.value);
        this._pageTitle = parsed.pageTitle;
        this._blocks = parsed.blocks;
        this._mode = 'blocks';
        rawWrap.classList.add('hidden');
        blocksScroll.classList.remove('hidden');
        btnRaw.classList.remove('active');
        btnBlocks.classList.add('active');
        await this.renderEditorArea();
      }
      this.updateEditorStatus();
    },

    async refreshNoteList() {
      const tree = await this._ctx.storage.listNotesTree();
      this._folders = tree.folders;
      this._notes = tree.notes;
      this.renderNoteListDom();
    },

    _buildTreeStructure(folders, notes) {
      const root = { name: '', path: '', folders: new Map(), notes: [] };

      const ensureFolderNode = (folderPath) => {
        if (!folderPath) return root;
        let curr = root;
        let acc = '';
        for (const seg of folderPath.split('/')) {
          acc = acc ? `${acc}/${seg}` : seg;
          if (!curr.folders.has(seg)) {
            curr.folders.set(seg, { name: seg, path: acc, folders: new Map(), notes: [] });
          }
          curr = curr.folders.get(seg);
        }
        return curr;
      };

      for (const f of folders) ensureFolderNode(f);
      for (const n of notes) {
        const node = ensureFolderNode(n.folder || '');
        node.notes.push(n);
      }
      return root;
    },

    async handleMoveNoteToFolder(notePath, targetFolder) {
      const { storage, kernel } = this._ctx;
      try {
        if (this._activeFilename === notePath && this._dirty) {
          await this.flushEditorSave();
        }
        const nextPath = await storage.moveNote(notePath, targetFolder);
        if (nextPath === notePath) return;
        if (this._activeFilename === notePath) {
          this._activeFilename = nextPath;
          const titleEl = this._container?.querySelector('#notes-active-title');
          if (titleEl) titleEl.textContent = nextPath;
        }
        if (targetFolder) {
          // Ensure target folder chain is expanded
          let acc = '';
          for (const seg of targetFolder.split('/')) {
            acc = acc ? `${acc}/${seg}` : seg;
            this._collapsedFolders.delete(acc);
          }
        }
        await this.refreshNoteList();
        kernel.toast(`Moved to ${targetFolder ? `${targetFolder}/` : 'notes/'}`, 'success');
      } catch (err) {
        kernel.toast(`Move failed: ${err.message}`, 'error');
      }
    },

    renderNoteListDom() {
      const { kernel } = this._ctx;
      const listEl = this._container.querySelector('#notes-file-list');
      if (!listEl) return;

      const q = this._searchQuery.trim().toLowerCase();
      listEl.innerHTML = '';

      // Root drop target header (allows dragging any file back to notes/ root)
      const rootDrop = document.createElement('div');
      rootDrop.className = 'tree-root-row';
      rootDrop.innerHTML = `<span class="mono">notes/</span><span class="muted" style="font-size:10.5px">drop to move to root</span>`;
      rootDrop.addEventListener('dragover', (e) => {
        if (!this._dragNotePath) return;
        e.preventDefault();
        rootDrop.classList.add('tree-drop-target');
      });
      rootDrop.addEventListener('dragleave', () => rootDrop.classList.remove('tree-drop-target'));
      rootDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        rootDrop.classList.remove('tree-drop-target');
        const notePath = e.dataTransfer.getData('text/plain') || this._dragNotePath;
        if (notePath) this.handleMoveNoteToFolder(notePath, '');
      });
      listEl.appendChild(rootDrop);

      if (q) {
        const filtered = this._notes.filter((n) => n.path.toLowerCase().includes(q));
        if (filtered.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'muted';
          empty.style.cssText = 'font-size:12px;padding:12px;text-align:center';
          empty.textContent = 'No matching pages';
          listEl.appendChild(empty);
          return;
        }
        for (const note of filtered) {
          listEl.appendChild(this._buildNoteTreeItem(note, 0, true));
        }
        return;
      }

      if (this._folders.length === 0 && this._notes.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted';
        empty.style.cssText = 'font-size:12px;padding:12px;text-align:center';
        empty.textContent = 'No pages or folders yet';
        listEl.appendChild(empty);
        return;
      }

      const rootNode = this._buildTreeStructure(this._folders, this._notes);
      this._renderTreeNode(rootNode, listEl, 0);
    },

    _renderTreeNode(node, container, depth) {
      const { kernel, storage } = this._ctx;

      // Render subfolders first (alphabetically)
      const subFolders = Array.from(node.folders.values()).sort((a, b) => a.name.localeCompare(b.name));
      for (const folder of subFolders) {
        const isCollapsed = this._collapsedFolders.has(folder.path);
        const folderRow = document.createElement('div');
        folderRow.className = 'tree-folder-row';
        folderRow.style.paddingLeft = `${8 + depth * 14}px`;
        folderRow.innerHTML = `
          <span class="tree-chevron">${isCollapsed ? '▸' : '▾'}</span>
          <span class="tree-folder-icon" aria-hidden="true">📁</span>
          <span class="tree-folder-name">${kernel.escapeHtml(folder.name)}</span>
          <span class="tree-folder-actions">
            <button type="button" class="tree-mini-btn" data-folder-add-note title="New page in ${kernel.escapeHtml(folder.path)}">+</button>
            <button type="button" class="tree-mini-btn" data-folder-delete title="Delete folder ${kernel.escapeHtml(folder.path)}">&times;</button>
          </span>
        `;

        folderRow.addEventListener('click', (e) => {
          if (e.target.closest('.tree-mini-btn')) return;
          if (this._collapsedFolders.has(folder.path)) {
            this._collapsedFolders.delete(folder.path);
          } else {
            this._collapsedFolders.add(folder.path);
          }
          this.renderNoteListDom();
        });

        folderRow.querySelector('[data-folder-add-note]').addEventListener('click', (e) => {
          e.stopPropagation();
          this.promptNewNote(folder.path);
        });

        folderRow.querySelector('[data-folder-delete]').addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!confirm(`Delete folder "${folder.path}" and all notes inside it?`)) return;
          try {
            if (this._activeFilename && (this._activeFilename === folder.path || this._activeFilename.startsWith(`${folder.path}/`))) {
              this._dirty = false;
              this._activeFilename = null;
              storage.revokeAssetUrls();
            }
            await storage.deleteFolder(folder.path);
            await this.refreshNoteList();
            if (!this._activeFilename) {
              if (this._notes.length > 0) {
                await this.openNote(this._notes[0].path);
              } else {
                this._container.querySelector('#notes-editor-wrap').classList.add('hidden');
                this._container.querySelector('#notes-empty').classList.remove('hidden');
              }
            }
            kernel.toast(`Deleted folder "${folder.path}"`, 'info');
          } catch (err) {
            kernel.toast(`Delete folder failed: ${err.message}`, 'error');
          }
        });

        // Drag-and-drop target for moving .md files into this folder
        folderRow.addEventListener('dragover', (e) => {
          if (!this._dragNotePath) return;
          e.preventDefault();
          folderRow.classList.add('tree-drop-target');
        });
        folderRow.addEventListener('dragleave', () => folderRow.classList.remove('tree-drop-target'));
        folderRow.addEventListener('drop', (e) => {
          e.preventDefault();
          folderRow.classList.remove('tree-drop-target');
          const notePath = e.dataTransfer.getData('text/plain') || this._dragNotePath;
          if (notePath) this.handleMoveNoteToFolder(notePath, folder.path);
        });

        container.appendChild(folderRow);

        if (!isCollapsed) {
          this._renderTreeNode(folder, container, depth + 1);
        }
      }

      // Render .md notes in this folder
      const sortedNotes = [...node.notes].sort((a, b) => a.name.localeCompare(b.name));
      for (const note of sortedNotes) {
        container.appendChild(this._buildNoteTreeItem(note, depth, false));
      }
    },

    _buildNoteTreeItem(note, depth, showFullPath) {
      const { kernel } = this._ctx;
      const item = document.createElement('button');
      item.type = 'button';
      item.draggable = true;
      item.className = `note-list-item ${note.path === this._activeFilename ? 'active' : ''}`;
      item.style.paddingLeft = `${10 + depth * 14}px`;
      item.title = `${note.path} (drag onto any folder to move)`;
      const rawLabel = showFullPath ? note.path : note.name;
      const displayLabel = rawLabel.replace(/\.md$/i, '');
      item.innerHTML = `
        <span class="tree-file-icon" aria-hidden="true">📄</span>
        <div class="note-list-info">
          <div class="note-list-name">${kernel.escapeHtml(displayLabel)}</div>
          <div class="note-list-date">${new Date(note.lastModified).toLocaleDateString()} &bull; ${(note.size / 1024).toFixed(1)} KB</div>
        </div>
      `;
      item.addEventListener('click', () => this.openNote(note.path));
      item.addEventListener('dragstart', (e) => {
        this._dragNotePath = note.path;
        e.dataTransfer.setData('text/plain', note.path);
        e.dataTransfer.effectAllowed = 'move';
        item.classList.add('is-dragging');
      });
      item.addEventListener('dragend', () => {
        this._dragNotePath = null;
        item.classList.remove('is-dragging');
        this._container?.querySelectorAll('.tree-drop-target').forEach((el) => el.classList.remove('tree-drop-target'));
      });
      return item;
    },

    async openNote(filename) {
      const { storage, kernel } = this._ctx;
      if (this._dirty && this._activeFilename && this._activeFilename !== filename) {
        await this.flushEditorSave();
      }

      if (this._activeFilename !== filename) {
        storage.revokeAssetUrls();
      }

      try {
        const content = await storage.readNote(filename);
        this._activeFilename = filename;
        this._dirty = false;
        this._focusedBlockId = null;

        // Auto-expand parent folders so active nested note is visible in the tree
        if (filename.includes('/')) {
          const parts = filename.split('/').slice(0, -1);
          let acc = '';
          for (const seg of parts) {
            acc = acc ? `${acc}/${seg}` : seg;
            this._collapsedFolders.delete(acc);
          }
        }

        const parsed = parseMarkdownToDocument(content);
        this._pageTitle = parsed.pageTitle;
        this._blocks = parsed.blocks;

        this._container.querySelector('#notes-empty').classList.add('hidden');
        this._container.querySelector('#notes-editor-wrap').classList.remove('hidden');
        this._container.querySelector('#notes-active-title').textContent = filename;

        if (this._mode === 'raw') {
          this._container.querySelector('#notes-raw-textarea').value = content;
        } else {
          await this.renderEditorArea();
        }
        this.updateEditorStatus();
        this.renderNoteListDom();
      } catch (err) {
        kernel.toast(`Could not open ${filename}: ${err.message}`, 'error');
      }
    },

    async renderEditorArea() {
      const titleInput = this._container?.querySelector('#notion-page-title');
      if (titleInput) {
        titleInput.value = this._pageTitle;
      }
      await this.renderBlocks();
    },

    async renderBlocks() {
      const listEl = this._container?.querySelector('#notion-blocks-list');
      if (!listEl) return;

      listEl.innerHTML = '';
      let numCounter = 0;

      for (let idx = 0; idx < this._blocks.length; idx += 1) {
        const block = this._blocks[idx];
        if (block.type === 'numbered') {
          numCounter += 1;
        } else {
          numCounter = 0;
        }

        const row = this._buildBlockDom(block, idx, numCounter);
        listEl.appendChild(row);
      }

      // Auto-size visible textareas after DOM insertion
      listEl.querySelectorAll('textarea').forEach(autoResizeTextarea);

      // Resolve portable assets/... images via FileHandle + ObjectURL
      const assetImgs = listEl.querySelectorAll('img[data-asset-src]');
      await Promise.all(Array.from(assetImgs).map(async (img) => {
        const relPath = img.dataset.assetSrc;
        const objectUrl = await this._ctx.storage.resolveAssetUrl(relPath);
        if (objectUrl) {
          img.src = objectUrl;
        } else {
          img.alt = `Missing local asset: ${relPath}`;
        }
      }));

      this.updateEditorStatus();
    },

    _buildBlockDom(block, idx, numLabel) {
      const { kernel } = this._ctx;
      const row = document.createElement('div');
      row.className = 'notion-block';
      row.dataset.blockId = block.id;
      row.dataset.type = block.type;
      if (block.type === 'todo') {
        row.dataset.checked = String(Boolean(block.checked));
      }
      if (block.id === this._focusedBlockId) {
        row.classList.add('is-focused');
      }

      // Left Gutter (+ and drag/menu handle)
      const gutter = document.createElement('div');
      gutter.className = 'notion-gutter';
      gutter.innerHTML = `
        <button type="button" class="gutter-btn" data-gutter-add title="Insert block below">+</button>
        <button type="button" class="gutter-btn drag-handle" draggable="true" data-gutter-menu title="Drag to reorder or click for menu">&#8942;&#8942;</button>
      `;

      gutter.querySelector('[data-gutter-add]').addEventListener('click', (e) => {
        e.stopPropagation();
        const newBlock = createBlock('paragraph');
        this._blocks.splice(idx + 1, 0, newBlock);
        this.markDirty();
        this.renderBlocks().then(() => {
          this.focusBlock(newBlock.id, 0);
          const targetRow = this._container.querySelector(`.notion-block[data-block-id="${newBlock.id}"]`);
          if (targetRow) this.openSlashMenu(newBlock.id, targetRow, '');
        });
      });

      const handleBtn = gutter.querySelector('[data-gutter-menu]');
      handleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openBlockActionMenu(block.id, handleBtn);
      });

      handleBtn.addEventListener('dragstart', (e) => {
        this._dragBlockId = block.id;
        e.dataTransfer.setData('text/plain', block.id);
        e.dataTransfer.effectAllowed = 'move';
      });
      handleBtn.addEventListener('dragend', () => {
        this._dragBlockId = null;
        this._container.querySelectorAll('.drop-before, .drop-after').forEach((el) => {
          el.classList.remove('drop-before', 'drop-after');
        });
      });

      // Block drop target
      row.addEventListener('dragover', (e) => {
        if (!this._dragBlockId || this._dragBlockId === block.id) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        const isBefore = e.clientY < rect.top + rect.height / 2;
        row.classList.toggle('drop-before', isBefore);
        row.classList.toggle('drop-after', !isBefore);
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drop-before', 'drop-after');
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const isBefore = row.classList.contains('drop-before');
        row.classList.remove('drop-before', 'drop-after');
        const sourceId = e.dataTransfer.getData('text/plain') || this._dragBlockId;
        if (!sourceId || sourceId === block.id) return;
        this.moveBlockRelative(sourceId, block.id, isBefore);
      });

      row.appendChild(gutter);

      // Block Body
      const body = document.createElement('div');
      body.className = 'notion-block-body';

      if (block.type === 'divider') {
        body.innerHTML = `<div class="notion-divider-line" tabindex="0"><hr></div>`;
        body.querySelector('.notion-divider-line').addEventListener('keydown', (e) => {
          if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault();
            this.deleteBlockById(block.id);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            this.insertParagraphAfter(block.id);
          }
        });
      } else if (block.type === 'code') {
        body.appendChild(this._buildCodeBlock(block, row));
      } else if (block.type === 'image') {
        body.appendChild(this._buildImageBlock(block));
      } else if (block.type === 'table') {
        body.appendChild(this._buildTableBlock(block));
      } else {
        body.appendChild(this._buildTextBlock(block, row, numLabel, kernel));
      }

      row.appendChild(body);
      return row;
    },

    _computeDisplayClass(block) {
      if (block.text) return 'notion-display';
      const showHint = block.type !== 'paragraph' || this._blocks.length <= 1;
      return showHint ? 'notion-display is-empty show-placeholder' : 'notion-display is-empty';
    },

    _buildTextBlock(block, row, numLabel, kernel) {
      const wrap = document.createElement('div');
      const placeholders = {
        h1: 'Heading 1',
        h2: 'Heading 2',
        h3: 'Heading 3',
        todo: 'To-do item',
        bullet: 'List item',
        numbered: 'List item',
        quote: 'Quote or callout...',
        paragraph: "Type '/' for commands..."
      };

      const editorWrap = document.createElement('div');
      editorWrap.style.flex = '1';
      editorWrap.style.minWidth = '0';

      const display = document.createElement('div');
      display.className = this._computeDisplayClass(block);
      display.dataset.placeholder = placeholders[block.type] || '';
      display.innerHTML = block.text ? renderInlineHtml(block.text, kernel.escapeHtml.bind(kernel)) : '';

      const textarea = document.createElement('textarea');
      textarea.className = 'notion-input';
      textarea.rows = 1;
      textarea.value = block.text || '';
      textarea.placeholder = placeholders[block.type] || '';

      display.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        const sel = window.getSelection ? String(window.getSelection()) : '';
        if (sel && sel.trim().length > 0) return;
        this.focusBlock(block.id, textarea.value.length);
      });

      textarea.addEventListener('focus', () => {
        this._focusedBlockId = block.id;
        row.classList.add('is-focused');
        autoResizeTextarea(textarea);
      });

      textarea.addEventListener('blur', () => {
        // Delay slightly so toolbar / format bar clicks register before blur hides textarea
        setTimeout(() => {
          if (document.activeElement !== textarea) {
            row.classList.remove('is-focused');
            display.className = this._computeDisplayClass(block);
            display.innerHTML = block.text ? renderInlineHtml(block.text, kernel.escapeHtml.bind(kernel)) : '';
            this.hideFormatBar();
          }
        }, 120);
      });

      textarea.addEventListener('mouseup', () => this.maybeShowFormatBar(textarea, block));
      textarea.addEventListener('keyup', (e) => {
        if (e.shiftKey) this.maybeShowFormatBar(textarea, block);
      });

      // Smart Paste: normalize external clipboard text (e.g., Notepad) & split multi-line paste into clean blocks
      textarea.addEventListener('paste', (e) => {
        if (Array.from(e.clipboardData?.items || []).some((it) => it.kind === 'file' && it.type.startsWith('image/'))) {
          return;
        }
        const rawClip = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        if (!rawClip) return;

        e.preventDefault();
        const norm = normalizeClipboardText(rawClip);
        const isSingleLine = !norm.includes('\n') || (norm.endsWith('\n') && !norm.slice(0, -1).includes('\n'));

        if (isSingleLine) {
          const singleLine = norm.endsWith('\n') ? norm.slice(0, -1) : norm;
          const s = textarea.selectionStart;
          const end = textarea.selectionEnd;
          const nextVal = textarea.value.slice(0, s) + singleLine + textarea.value.slice(end);
          textarea.value = nextVal;
          block.text = nextVal;
          const nextPos = s + singleLine.length;
          textarea.selectionStart = nextPos;
          textarea.selectionEnd = nextPos;
          autoResizeTextarea(textarea);
          this.closePopover();
          this.markDirty();
          this.updateEditorStatus();
          return;
        }

        const idx = this._blocks.findIndex((b) => b.id === block.id);
        if (idx < 0) return;

        const s = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const before = textarea.value.slice(0, s);
        const after = textarea.value.slice(end);

        // Plain multi-line text pasted inside a Quote block stays inside the Quote block
        if (block.type === 'quote' && !/^(?:`{3,}|#{1,6}\s|\s*[-*+•]\s|\s*\d+[.)]\s)/m.test(norm)) {
          const cleanQuote = norm.endsWith('\n') && !norm.endsWith('\n\n') ? norm.slice(0, -1) : norm;
          const nextVal = before + cleanQuote + after;
          textarea.value = nextVal;
          block.text = nextVal;
          const nextPos = before.length + cleanQuote.length;
          textarea.selectionStart = nextPos;
          textarea.selectionEnd = nextPos;
          autoResizeTextarea(textarea);
          this.closePopover();
          this.markDirty();
          this.updateEditorStatus();
          return;
        }

        const pastedBlocks = parsePastedTextToBlocks(rawClip);
        let replacement = [];
        let focusTargetId = null;
        let focusCursorPos = 0;

        if (before === '' && after === '') {
          const isListType = block.type === 'bullet' || block.type === 'numbered' || block.type === 'todo';
          const allPlainParagraphs = pastedBlocks.every((b) => b.type === 'paragraph');
          if (isListType && allPlainParagraphs) {
            replacement = pastedBlocks.map((b) => {
              if (isSpacerBlock(b)) return b;
              return createBlock(block.type, {
                ...(block.type === 'todo' ? { checked: false } : {}),
                text: b.text
              });
            });
          } else {
            replacement = pastedBlocks;
          }
          const last = replacement[replacement.length - 1];
          focusTargetId = last.id;
          focusCursorPos = (last.text ?? last.code ?? '').length;
        } else {
          const first = pastedBlocks[0];
          const rest = pastedBlocks.slice(1);
          if (typeof first.text === 'string' && first.type === 'paragraph') {
            const mergedFirst = createBlock(block.type, {
              ...(block.type === 'todo' ? { checked: Boolean(block.checked) } : {}),
              text: before + first.text
            });
            replacement.push(mergedFirst, ...rest);
          } else {
            if (before !== '') {
              replacement.push(createBlock(block.type, {
                ...(block.type === 'todo' ? { checked: Boolean(block.checked) } : {}),
                text: before
              }));
            }
            replacement.push(...pastedBlocks);
          }

          const lastInserted = replacement[replacement.length - 1];
          if (after !== '') {
            if (lastInserted && typeof lastInserted.text === 'string') {
              focusTargetId = lastInserted.id;
              focusCursorPos = (lastInserted.text || '').length;
              lastInserted.text = (lastInserted.text || '') + after;
            } else {
              const tail = createBlock('paragraph', { text: after });
              replacement.push(tail);
              focusTargetId = tail.id;
              focusCursorPos = 0;
            }
          } else if (lastInserted) {
            focusTargetId = lastInserted.id;
            focusCursorPos = (lastInserted.text ?? lastInserted.code ?? '').length;
          }
        }

        this._blocks.splice(idx, 1, ...replacement);
        this.closePopover();
        this.markDirty();
        this.renderBlocks().then(() => {
          if (focusTargetId) {
            const targetBlock = this._blocks.find((b) => b.id === focusTargetId);
            if (targetBlock && targetBlock.type !== 'divider' && targetBlock.type !== 'table' && targetBlock.type !== 'image') {
              this.focusBlock(focusTargetId, focusCursorPos);
            }
          }
        });
      });

      textarea.addEventListener('input', () => {
        block.text = textarea.value;
        autoResizeTextarea(textarea);
        this.markDirty();
        this.updateEditorStatus();

        // Markdown Space Shortcuts (classic Notion live conversions)
        if (block.type === 'paragraph') {
          const val = textarea.value;
          const shortcutMap = [
            { re: /^#\s$/, type: 'h1' },
            { re: /^##\s$/, type: 'h2' },
            { re: /^###\s$/, type: 'h3' },
            { re: /^[-*]\s$/, type: 'bullet' },
            { re: /^1\.\s$/, type: 'numbered' },
            { re: /^\[\s?\]\s$/, type: 'todo', checked: false },
            { re: /^\[[xX]\]\s$/, type: 'todo', checked: true },
            { re: /^>\s$/, type: 'quote' }
          ];
          for (const rule of shortcutMap) {
            if (rule.re.test(val)) {
              block.type = rule.type;
              block.text = '';
              if (rule.type === 'todo') block.checked = Boolean(rule.checked);
              this.closePopover();
              this.renderBlocks().then(() => this.focusBlock(block.id, 0));
              return;
            }
          }
          if (val === '---') {
            block.type = 'divider';
            delete block.text;
            const nextPara = createBlock('paragraph');
            const idx = this._blocks.findIndex((b) => b.id === block.id);
            this._blocks.splice(idx + 1, 0, nextPara);
            this.closePopover();
            this.renderBlocks().then(() => this.focusBlock(nextPara.id, 0));
            return;
          }
        }

        // Slash Command Palette Trigger
        if (textarea.value.startsWith('/')) {
          const query = textarea.value.slice(1).split(/\s/)[0];
          this.openSlashMenu(block.id, row, query);
        } else if (this._slashState && this._slashState.blockId === block.id) {
          this.closePopover();
        }
      });

      textarea.addEventListener('keydown', (e) => {
        // Handle Slash Menu keyboard navigation first
        if (this._slashState && this._slashState.blockId === block.id) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            this.moveSlashSelection(1);
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            this.moveSlashSelection(-1);
            return;
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            this.applyActiveSlashItem();
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            this.closePopover();
            return;
          }
        }

        // Inline formatting shortcuts: Ctrl+B, Ctrl+I, Ctrl+E
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
          const k = e.key.toLowerCase();
          if (k === 'b') {
            e.preventDefault();
            this.wrapSelection(textarea, block, '**', '**');
            return;
          }
          if (k === 'i') {
            e.preventDefault();
            this.wrapSelection(textarea, block, '*', '*');
            return;
          }
          if (k === 'e') {
            e.preventDefault();
            this.wrapSelection(textarea, block, '`', '`');
            return;
          }
        }

        // ```lang + Enter converts paragraph into Code Block
        if (e.key === 'Enter' && !e.shiftKey && block.type === 'paragraph') {
          const fenceTrigger = textarea.value.trim().match(/^```([a-zA-Z0-9_-]*)$/);
          if (fenceTrigger) {
            e.preventDefault();
            block.type = 'code';
            block.lang = fenceTrigger[1] || 'bash';
            block.code = '';
            delete block.text;
            this.markDirty();
            this.renderBlocks().then(() => this.focusBlock(block.id, 0));
            return;
          }
        }

        // Enter splits block (or exits empty list/todo/quote back to paragraph)
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this.handleBlockEnter(block, textarea);
          return;
        }

        // Backspace at position 0 un-formats or merges with previous block
        if (e.key === 'Backspace' && textarea.selectionStart === 0 && textarea.selectionEnd === 0) {
          e.preventDefault();
          this.handleBlockBackspaceAtStart(block);
          return;
        }

        // ArrowUp / ArrowDown across blocks
        if (e.key === 'ArrowUp' && textarea.selectionStart === 0) {
          const prev = this.findAdjacentEditable(block.id, -1);
          if (prev) {
            e.preventDefault();
            this.focusBlock(prev.id, (prev.text || prev.code || '').length);
          } else {
            e.preventDefault();
            this._container.querySelector('#notion-page-title')?.focus();
          }
        } else if (e.key === 'ArrowDown' && textarea.selectionStart === textarea.value.length) {
          const next = this.findAdjacentEditable(block.id, 1);
          if (next) {
            e.preventDefault();
            this.focusBlock(next.id, 0);
          }
        }
      });

      editorWrap.appendChild(display);
      editorWrap.appendChild(textarea);

      if (block.type === 'bullet' || block.type === 'numbered' || block.type === 'todo') {
        wrap.className = 'notion-list-row';
        if (block.type === 'bullet') {
          const marker = document.createElement('span');
          marker.className = 'notion-bullet-marker';
          marker.textContent = '•';
          wrap.appendChild(marker);
        } else if (block.type === 'numbered') {
          const marker = document.createElement('span');
          marker.className = 'notion-number-marker';
          marker.textContent = `${numLabel}.`;
          wrap.appendChild(marker);
        } else {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'notion-todo-checkbox';
          cb.checked = Boolean(block.checked);
          cb.addEventListener('change', () => {
            block.checked = cb.checked;
            row.dataset.checked = String(cb.checked);
            this.markDirty();
          });
          wrap.appendChild(cb);
        }
        wrap.appendChild(editorWrap);
        return wrap;
      }

      if (block.type === 'quote') {
        wrap.className = 'notion-quote-box';
        wrap.appendChild(editorWrap);
        return wrap;
      }

      wrap.appendChild(editorWrap);
      return wrap;
    },

    _buildCodeBlock(block, row) {
      const { kernel } = this._ctx;
      const box = document.createElement('div');
      box.className = 'code-block-wrapper';

      const header = document.createElement('div');
      header.className = 'code-block-header';

      const langSelect = document.createElement('select');
      langSelect.className = 'code-lang-select';
      const opts = CODE_LANGS.includes(block.lang) ? CODE_LANGS : [block.lang, ...CODE_LANGS];
      langSelect.innerHTML = opts
        .map((l) => `<option value="${kernel.escapeHtml(l)}" ${l === block.lang ? 'selected' : ''}>${kernel.escapeHtml(l)}</option>`)
        .join('');

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-xs';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async () => {
        const ok = await kernel.copyText(block.code || '', 'Code block copied');
        if (ok) {
          copyBtn.textContent = 'Copied!';
          setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
        }
      });

      header.appendChild(langSelect);
      header.appendChild(copyBtn);

      const preview = document.createElement('pre');
      preview.className = 'code-block-preview';
      preview.dataset.placeholder = '// Enter commands or configuration snippet...';
      const codeEl = document.createElement('code');
      codeEl.className = 'syntax-code';
      preview.appendChild(codeEl);

      const updatePreview = () => {
        const rawCode = block.code || '';
        if (rawCode) {
          preview.classList.remove('is-empty');
          codeEl.innerHTML = window.SyntaxHighlighter
            ? window.SyntaxHighlighter.highlight(rawCode, block.lang || 'bash')
            : kernel.escapeHtml(rawCode);
        } else {
          preview.classList.add('is-empty');
          codeEl.innerHTML = '';
        }
      };
      updatePreview();

      langSelect.addEventListener('change', () => {
        block.lang = langSelect.value;
        updatePreview();
        this.markDirty();
      });

      preview.addEventListener('click', () => {
        const sel = window.getSelection ? String(window.getSelection()) : '';
        if (sel && sel.trim().length > 0) return;
        this.focusBlock(block.id, (block.code || '').length);
      });

      const ta = document.createElement('textarea');
      ta.className = 'code-block-textarea';
      ta.spellcheck = false;
      ta.rows = Math.max(2, String(block.code || '').split('\n').length);
      ta.value = block.code || '';
      ta.placeholder = '// Enter commands or configuration snippet...';

      ta.addEventListener('focus', () => {
        this._focusedBlockId = block.id;
        if (row) row.classList.add('is-focused');
        autoResizeTextarea(ta);
      });
      ta.addEventListener('blur', () => {
        setTimeout(() => {
          if (document.activeElement !== ta && document.activeElement !== langSelect) {
            if (row) row.classList.remove('is-focused');
            updatePreview();
          }
        }, 100);
      });
      ta.addEventListener('input', () => {
        block.code = ta.value;
        autoResizeTextarea(ta);
        this.markDirty();
        this.updateEditorStatus();
      });
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = ta.selectionStart;
          const end = ta.selectionEnd;
          ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(end);
          ta.selectionStart = s + 2;
          ta.selectionEnd = s + 2;
          block.code = ta.value;
          this.markDirty();
        } else if (e.key === 'Backspace' && ta.value === '' && ta.selectionStart === 0) {
          e.preventDefault();
          block.type = 'paragraph';
          block.text = '';
          delete block.code;
          delete block.lang;
          this.markDirty();
          this.renderBlocks().then(() => this.focusBlock(block.id, 0));
        } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          this.insertParagraphAfter(block.id);
        }
      });

      box.appendChild(header);
      box.appendChild(preview);
      box.appendChild(ta);
      return box;
    },

    _buildImageBlock(block) {
      const { kernel } = this._ctx;
      const card = document.createElement('div');
      card.className = 'notion-image-card';

      const img = document.createElement('img');
      img.alt = block.alt || 'image';
      if (block.src && (block.src.startsWith('assets/') || block.src.startsWith('./assets/'))) {
        img.dataset.assetSrc = block.src;
      } else if (block.src && /^https?:\/\//i.test(block.src)) {
        img.src = block.src;
      }

      const footer = document.createElement('div');
      footer.className = 'notion-image-footer';

      const caption = document.createElement('input');
      caption.type = 'text';
      caption.className = 'notion-image-caption';
      caption.value = block.alt || '';
      caption.placeholder = 'Add a caption...';
      caption.addEventListener('input', () => {
        block.alt = caption.value;
        img.alt = caption.value || 'image';
        this.markDirty();
      });

      const pathBadge = document.createElement('span');
      pathBadge.className = 'notion-image-path';
      pathBadge.textContent = block.src || '';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-xs btn-danger';
      delBtn.textContent = 'Remove';
      delBtn.addEventListener('click', () => this.deleteBlockById(block.id));

      footer.appendChild(caption);
      footer.appendChild(pathBadge);
      footer.appendChild(delBtn);

      card.appendChild(img);
      card.appendChild(footer);
      return card;
    },

    _buildTableBlock(block) {
      const wrap = document.createElement('div');
      wrap.className = 'notion-table-wrap';
      const table = document.createElement('table');
      table.className = 'notion-table';

      const rows = block.rows && block.rows.length ? block.rows : [['Col 1', 'Col 2'], ['', '']];
      block.rows = rows;

      const thead = document.createElement('thead');
      const headTr = document.createElement('tr');
      rows[0].forEach((cellVal, colIdx) => {
        const th = document.createElement('th');
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'notion-table-cell-input';
        input.value = cellVal;
        input.addEventListener('input', () => {
          rows[0][colIdx] = input.value;
          this.markDirty();
        });
        th.appendChild(input);
        headTr.appendChild(th);
      });
      thead.appendChild(headTr);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      rows.slice(1).forEach((r, rOffset) => {
        const tr = document.createElement('tr');
        const rIdx = rOffset + 1;
        r.forEach((cellVal, colIdx) => {
          const td = document.createElement('td');
          const input = document.createElement('input');
          input.type = 'text';
          input.className = 'notion-table-cell-input';
          input.value = cellVal;
          input.addEventListener('input', () => {
            rows[rIdx][colIdx] = input.value;
            this.markDirty();
          });
          td.appendChild(input);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);

      const controls = document.createElement('div');
      controls.className = 'notion-table-controls';
      controls.innerHTML = `
        <button type="button" class="btn btn-xs" data-t-add-row>+ Row</button>
        <button type="button" class="btn btn-xs" data-t-add-col>+ Col</button>
        <button type="button" class="btn btn-xs" data-t-del-row>- Row</button>
        <button type="button" class="btn btn-xs" data-t-del-col>- Col</button>
      `;

      controls.querySelector('[data-t-add-row]').addEventListener('click', () => {
        rows.push(Array(rows[0].length).fill(''));
        this.markDirty();
        this.renderBlocks();
      });
      controls.querySelector('[data-t-add-col]').addEventListener('click', () => {
        rows.forEach((r, idx) => r.push(idx === 0 ? `Col ${r.length + 1}` : ''));
        this.markDirty();
        this.renderBlocks();
      });
      controls.querySelector('[data-t-del-row]').addEventListener('click', () => {
        if (rows.length > 2) {
          rows.pop();
          this.markDirty();
          this.renderBlocks();
        }
      });
      controls.querySelector('[data-t-del-col]').addEventListener('click', () => {
        if (rows[0].length > 1) {
          rows.forEach((r) => r.pop());
          this.markDirty();
          this.renderBlocks();
        }
      });

      wrap.appendChild(controls);
      return wrap;
    },

    // ------------------------------------------------------------------------
    // Block Keyboard, Reordering, Slash Menu & Inline Format Bar
    // ------------------------------------------------------------------------

    handleBlockEnter(block, textarea) {
      const idx = this._blocks.findIndex((b) => b.id === block.id);
      if (idx < 0) return;

      const pos = textarea.selectionStart;
      const val = textarea.value;

      // Empty list/todo/quote converts back to plain paragraph
      if ((block.type === 'bullet' || block.type === 'numbered' || block.type === 'todo' || block.type === 'quote') && val === '') {
        block.type = 'paragraph';
        delete block.checked;
        this.markDirty();
        this.renderBlocks().then(() => this.focusBlock(block.id, 0));
        return;
      }

      const before = val.slice(0, pos);
      const after = val.slice(pos);
      block.text = before;

      const nextType = (block.type === 'bullet' || block.type === 'numbered' || block.type === 'todo')
        ? block.type
        : 'paragraph';

      const newBlock = createBlock(nextType, { text: after });
      this._blocks.splice(idx + 1, 0, newBlock);
      this.markDirty();
      this.renderBlocks().then(() => this.focusBlock(newBlock.id, 0));
    },

    handleBlockBackspaceAtStart(block) {
      const idx = this._blocks.findIndex((b) => b.id === block.id);
      if (idx < 0) return;

      if (block.type !== 'paragraph') {
        block.type = 'paragraph';
        delete block.checked;
        this.markDirty();
        this.renderBlocks().then(() => this.focusBlock(block.id, 0));
        return;
      }

      if (idx === 0) {
        if (!block.text) {
          this._container.querySelector('#notion-page-title')?.focus();
        }
        return;
      }

      const prev = this._blocks[idx - 1];
      if (typeof prev.text === 'string') {
        const mergeCursor = prev.text.length;
        prev.text += block.text || '';
        this._blocks.splice(idx, 1);
        this.markDirty();
        this.renderBlocks().then(() => this.focusBlock(prev.id, mergeCursor));
      } else if (!block.text) {
        this._blocks.splice(idx, 1);
        this.markDirty();
        this.renderBlocks().then(() => {
          const fallback = this._blocks[idx - 1];
          if (fallback) this.focusBlock(fallback.id, 0);
        });
      }
    },

    insertParagraphAfter(blockId) {
      const idx = this._blocks.findIndex((b) => b.id === blockId);
      const next = createBlock('paragraph');
      this._blocks.splice(idx >= 0 ? idx + 1 : this._blocks.length, 0, next);
      this.markDirty();
      this.renderBlocks().then(() => this.focusBlock(next.id, 0));
    },

    deleteBlockById(blockId) {
      const idx = this._blocks.findIndex((b) => b.id === blockId);
      if (idx < 0) return;
      this._blocks.splice(idx, 1);
      if (this._blocks.length === 0) {
        this._blocks.push(createBlock('paragraph'));
      }
      this.markDirty();
      this.renderBlocks().then(() => {
        const target = this._blocks[Math.max(0, idx - 1)];
        if (target) this.focusBlock(target.id, 0);
      });
    },

    moveBlockRelative(sourceId, targetId, insertBefore) {
      const srcIdx = this._blocks.findIndex((b) => b.id === sourceId);
      if (srcIdx < 0) return;
      const [moved] = this._blocks.splice(srcIdx, 1);
      let tgtIdx = this._blocks.findIndex((b) => b.id === targetId);
      if (tgtIdx < 0) tgtIdx = this._blocks.length;
      if (!insertBefore) tgtIdx += 1;
      this._blocks.splice(tgtIdx, 0, moved);
      this.markDirty();
      this.renderBlocks();
    },

    findAdjacentEditable(blockId, dir) {
      const idx = this._blocks.findIndex((b) => b.id === blockId);
      let cursor = idx + dir;
      while (cursor >= 0 && cursor < this._blocks.length) {
        const candidate = this._blocks[cursor];
        if (candidate.type !== 'divider' && candidate.type !== 'image' && candidate.type !== 'table') {
          return candidate;
        }
        cursor += dir;
      }
      return null;
    },

    focusBlock(blockId, cursorPos = 0) {
      this._focusedBlockId = blockId;
      const row = this._container?.querySelector(`.notion-block[data-block-id="${blockId}"]`);
      if (!row) return;
      this._container.querySelectorAll('.notion-block.is-focused').forEach((el) => el.classList.remove('is-focused'));
      row.classList.add('is-focused');
      const input = row.querySelector('textarea');
      if (input) {
        input.focus();
        const clamped = Math.max(0, Math.min(cursorPos, input.value.length));
        input.selectionStart = clamped;
        input.selectionEnd = clamped;
        autoResizeTextarea(input);
      }
    },

    wrapSelection(textarea, block, prefix, suffix) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const val = textarea.value;
      const selected = val.slice(start, end);
      const next = val.slice(0, start) + prefix + selected + suffix + val.slice(end);
      textarea.value = next;
      block.text = next;
      if (start === end) {
        textarea.selectionStart = start + prefix.length;
        textarea.selectionEnd = start + prefix.length;
      } else {
        textarea.selectionStart = start + prefix.length;
        textarea.selectionEnd = end + prefix.length;
      }
      textarea.focus();
      this.markDirty();
    },

    maybeShowFormatBar(textarea, block) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      if (start === end) {
        this.hideFormatBar();
        return;
      }
      this.hideFormatBar();

      const rect = textarea.getBoundingClientRect();
      const bar = document.createElement('div');
      bar.className = 'notion-format-bar';
      bar.style.left = `${Math.max(16, Math.min(rect.left + 20, window.innerWidth - 240))}px`;
      bar.style.top = `${Math.max(12, rect.top - 40)}px`;

      const actions = [
        { label: 'B', title: 'Bold (Ctrl+B)', fn: () => this.wrapSelection(textarea, block, '**', '**') },
        { label: 'I', title: 'Italic (Ctrl+I)', fn: () => this.wrapSelection(textarea, block, '*', '*') },
        { label: '<>', title: 'Inline Code (Ctrl+E)', fn: () => this.wrapSelection(textarea, block, '`', '`') },
        { label: 'S', title: 'Strikethrough', fn: () => this.wrapSelection(textarea, block, '~~', '~~') },
        {
          label: 'Link',
          title: 'Insert Link',
          fn: () => {
            const url = prompt('Enter URL (https:// or ssh://):', 'https://');
            if (!url) return;
            const s = textarea.selectionStart;
            const e = textarea.selectionEnd;
            const label = textarea.value.slice(s, e) || 'link';
            const md = `[${label}](${url.trim()})`;
            textarea.value = textarea.value.slice(0, s) + md + textarea.value.slice(e);
            block.text = textarea.value;
            this.markDirty();
          }
        }
      ];

      actions.forEach((act) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-xs';
        btn.textContent = act.label;
        btn.title = act.title;
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          act.fn();
          this.hideFormatBar();
        });
        bar.appendChild(btn);
      });

      document.body.appendChild(bar);
      this._formatBarEl = bar;
    },

    hideFormatBar() {
      if (this._formatBarEl) {
        this._formatBarEl.remove();
        this._formatBarEl = null;
      }
    },

    openSlashMenu(blockId, anchorRow, query = '') {
      const q = String(query || '').toLowerCase();
      const filtered = SLASH_ITEMS.filter((item) =>
        !q || item.label.toLowerCase().includes(q) || item.keywords.includes(q)
      );

      if (filtered.length === 0) {
        this.closePopover();
        return;
      }

      const prevIdx = this._slashState?.blockId === blockId ? this._slashState.activeIndex : 0;
      const activeIndex = Math.min(prevIdx, filtered.length - 1);

      // Must create popover BEFORE setting _slashState, because _ensurePopover calls closePopover()
      const pop = this._ensurePopover(anchorRow);
      this._slashState = { blockId, items: filtered, activeIndex };
      pop.innerHTML = `<div class="notion-popover-section">Insert Block <span class="muted" style="font-weight:400">(↑↓ Enter Esc)</span></div>`;

      filtered.forEach((item, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `notion-menu-item ${idx === activeIndex ? 'active' : ''}`;
        btn.innerHTML = `
          <span class="notion-menu-icon">${item.icon}</span>
          <span class="notion-menu-meta">
            <span>${item.label}</span>
            <span class="notion-menu-desc">${item.desc}</span>
          </span>
        `;
        btn.addEventListener('mouseenter', () => {
          if (!this._slashState || !this._popoverEl) return;
          this._slashState.activeIndex = idx;
          this._popoverEl.querySelectorAll('.notion-menu-item').forEach((b, i) => {
            b.classList.toggle('active', i === idx);
          });
        });
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          this.applySlashItem(blockId, item.type);
        });
        pop.appendChild(btn);
      });
    },

    moveSlashSelection(delta) {
      if (!this._slashState || !this._popoverEl) return;
      const len = this._slashState.items.length;
      this._slashState.activeIndex = (this._slashState.activeIndex + delta + len) % len;
      const btns = this._popoverEl.querySelectorAll('.notion-menu-item');
      btns.forEach((b, i) => b.classList.toggle('active', i === this._slashState.activeIndex));
      btns[this._slashState.activeIndex]?.scrollIntoView({ block: 'nearest' });
    },

    applyActiveSlashItem() {
      if (!this._slashState) return;
      const item = this._slashState.items[this._slashState.activeIndex];
      if (item) {
        this.applySlashItem(this._slashState.blockId, item.type);
      }
    },

    applySlashItem(blockId, targetType) {
      const idx = this._blocks.findIndex((b) => b.id === blockId);
      if (idx < 0) return;

      const fresh = createBlock(targetType);
      if (targetType === 'divider') {
        const afterPara = createBlock('paragraph');
        this._blocks.splice(idx, 1, fresh, afterPara);
        this.closePopover();
        this.markDirty();
        this.renderBlocks().then(() => this.focusBlock(afterPara.id, 0));
        return;
      }

      this._blocks.splice(idx, 1, fresh);
      this.closePopover();
      this.markDirty();
      this.renderBlocks().then(() => {
        if (targetType !== 'table' && targetType !== 'image') {
          this.focusBlock(fresh.id, 0);
        }
      });
    },

    openBlockActionMenu(blockId, anchorEl) {
      const idx = this._blocks.findIndex((b) => b.id === blockId);
      const block = this._blocks[idx];
      if (!block) return;

      this._slashState = null;
      const pop = this._ensurePopover(anchorEl);
      pop.innerHTML = `<div class="notion-popover-section">Block Actions</div>`;

      const addAction = (icon, label, handler) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'notion-menu-item';
        btn.innerHTML = `<span class="notion-menu-icon">${icon}</span><span>${label}</span>`;
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          this.closePopover();
          handler();
        });
        pop.appendChild(btn);
      };

      if (idx > 0) {
        addAction('↑', 'Move Up', () => {
          [this._blocks[idx - 1], this._blocks[idx]] = [this._blocks[idx], this._blocks[idx - 1]];
          this.markDirty();
          this.renderBlocks();
        });
      }
      if (idx < this._blocks.length - 1) {
        addAction('↓', 'Move Down', () => {
          [this._blocks[idx + 1], this._blocks[idx]] = [this._blocks[idx], this._blocks[idx + 1]];
          this.markDirty();
          this.renderBlocks();
        });
      }
      addAction('⧉', 'Duplicate Block', () => {
        const copy = { ...JSON.parse(JSON.stringify(block)), id: nextBlockId() };
        this._blocks.splice(idx + 1, 0, copy);
        this.markDirty();
        this.renderBlocks();
      });
      addAction('✕', 'Delete Block', () => this.deleteBlockById(blockId));

      if (typeof block.text === 'string') {
        const turnSec = document.createElement('div');
        turnSec.className = 'notion-popover-section';
        turnSec.textContent = 'Turn Into';
        pop.appendChild(turnSec);

        const turnTypes = SLASH_ITEMS.filter((s) =>
          ['paragraph', 'h1', 'h2', 'h3', 'todo', 'bullet', 'numbered', 'quote', 'code'].includes(s.type)
        );
        for (const t of turnTypes) {
          addAction(t.icon, t.label, () => {
            if (t.type === 'code') {
              block.code = block.text || '';
              block.lang = 'bash';
              delete block.text;
            } else if (t.type === 'todo') {
              block.checked = false;
            } else {
              delete block.checked;
            }
            block.type = t.type;
            this.markDirty();
            this.renderBlocks().then(() => this.focusBlock(block.id, 0));
          });
        }
      }
    },

    _ensurePopover(anchorEl) {
      this.closePopover();
      const pop = document.createElement('div');
      pop.className = 'notion-popover';
      const rect = anchorEl.getBoundingClientRect();
      const left = Math.max(12, Math.min(rect.left + 44, window.innerWidth - 275));
      const top = Math.min(rect.bottom + 4, window.innerHeight - 330);
      pop.style.left = `${left}px`;
      pop.style.top = `${Math.max(12, top)}px`;
      document.body.appendChild(pop);
      this._popoverEl = pop;
      return pop;
    },

    closePopover() {
      if (this._popoverEl) {
        this._popoverEl.remove();
        this._popoverEl = null;
      }
      this._slashState = null;
    },

    // ------------------------------------------------------------------------
    // Auto-Save, Status Bar & Note CRUD Modals
    // ------------------------------------------------------------------------

    markDirty() {
      this._dirty = true;
      this.updateEditorStatus();
      this.scheduleAutoSave();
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

      let markdown;
      if (this._mode === 'raw') {
        markdown = this._container?.querySelector('#notes-raw-textarea')?.value ?? '';
      } else {
        markdown = serializeDocumentToMarkdown(this._pageTitle, this._blocks);
      }

      await this._ctx.storage.writeNote(this._activeFilename, markdown);
      this._dirty = false;
      this.updateEditorStatus();
      await this.refreshNoteList();
    },

    updateEditorStatus() {
      const cursorInfo = this._container?.querySelector('#notes-cursor-info');
      const dirtyInfo = this._container?.querySelector('#notes-dirty-info');
      const metaStats = this._container?.querySelector('#notion-meta-stats');
      if (!cursorInfo || !dirtyInfo) return;

      const md = this._mode === 'raw'
        ? (this._container?.querySelector('#notes-raw-textarea')?.value || '')
        : serializeDocumentToMarkdown(this._pageTitle, this._blocks);

      const words = md.trim() ? md.trim().split(/\s+/).length : 0;
      const summary = `${this._blocks.length} block${this._blocks.length === 1 ? '' : 's'} • ${words} word${words === 1 ? '' : 's'}`;
      cursorInfo.textContent = summary;
      if (metaStats) metaStats.textContent = summary;

      dirtyInfo.textContent = this._dirty ? 'Unsaved changes...' : 'Saved to disk';
      dirtyInfo.style.color = this._dirty ? 'var(--accent-amber)' : 'var(--accent-green)';
    },

    promptNewNote(defaultFolder = '') {
      const { kernel, storage } = this._ctx;
      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field full">
            <label for="note-new-folder">Folder</label>
            <select id="note-new-folder" class="select mono">
              <option value="">notes/ (Root)</option>
              ${this._folders.map((f) => `<option value="${kernel.escapeHtml(f)}" ${f === defaultFolder ? 'selected' : ''}>notes/${kernel.escapeHtml(f)}/</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label for="note-new-name">Page Filename (.md)</label>
            <input id="note-new-name" class="input mono" type="text" required placeholder="e.g., k8s-incident-postmortem.md">
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="note-new-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Page</button>
        </div>
      `;
      form.querySelector('#note-new-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const folder = form.querySelector('#note-new-folder').value;
        const raw = form.querySelector('#note-new-name').value.trim();
        if (!raw) return;
        const fullPath = folder ? `${folder}/${raw}` : raw;
        try {
          const created = await storage.createNote(fullPath);
          kernel.closeModal();
          await this.refreshNoteList();
          await this.openNote(created);
          kernel.toast(`Created ${created}`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Create Markdown Page', form);
    },

    promptNewFolder(defaultParent = '') {
      const { kernel, storage } = this._ctx;
      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-grid">
          <div class="form-field full">
            <label for="folder-parent">Parent Folder</label>
            <select id="folder-parent" class="select mono">
              <option value="">notes/ (Root)</option>
              ${this._folders.map((f) => `<option value="${kernel.escapeHtml(f)}" ${f === defaultParent ? 'selected' : ''}>notes/${kernel.escapeHtml(f)}/</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label for="folder-new-name">Folder Name *</label>
            <input id="folder-new-name" class="input mono" type="text" required placeholder="e.g., linux, networking, k8s/prod">
          </div>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="folder-new-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Create Folder</button>
        </div>
      `;
      form.querySelector('#folder-new-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const parent = form.querySelector('#folder-parent').value;
        const name = form.querySelector('#folder-new-name').value.trim();
        if (!name) return;
        const fullPath = parent ? `${parent}/${name}` : name;
        try {
          const created = await storage.createFolder(fullPath);
          kernel.closeModal();
          await this.refreshNoteList();
          kernel.toast(`Created folder notes/${created}/`, 'success');
        } catch (err) {
          kernel.toast(err.message, 'error');
        }
      });
      kernel.openModal('Create Notes Folder', form);
    },

    promptMoveNote(targetPath = null) {
      const notePath = targetPath || this._activeFilename;
      if (!notePath) return;
      const { kernel } = this._ctx;
      const currentFolder = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : '';

      const form = document.createElement('form');
      form.innerHTML = `
        <div class="form-field">
          <label for="note-move-folder">Move <code class="mono">${kernel.escapeHtml(notePath)}</code> to:</label>
          <select id="note-move-folder" class="select mono">
            <option value="" ${currentFolder === '' ? 'selected' : ''}>notes/ (Root)</option>
            ${this._folders.map((f) => `<option value="${kernel.escapeHtml(f)}" ${f === currentFolder ? 'selected' : ''}>notes/${kernel.escapeHtml(f)}/</option>`).join('')}
          </select>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-secondary" id="note-move-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Move Page</button>
        </div>
      `;
      form.querySelector('#note-move-cancel').addEventListener('click', () => kernel.closeModal());
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const destFolder = form.querySelector('#note-move-folder').value;
        kernel.closeModal();
        await this.handleMoveNoteToFolder(notePath, destFolder);
      });
      kernel.openModal('Move Page to Folder', form);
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
      kernel.openModal('Rename Page', form);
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
