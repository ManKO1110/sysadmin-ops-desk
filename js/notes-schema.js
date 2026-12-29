(() => {
  'use strict';

  const FG_TOKENS = Object.freeze(['red', 'amber', 'green', 'blue', 'purple', 'muted']);
  const BG_TOKENS = Object.freeze(['yellow', 'green', 'blue', 'pink', 'amber']);
  const ALIGN_TOKENS = Object.freeze(['left', 'center', 'right']);

  const FG_SET = new Set(FG_TOKENS);
  const BG_SET = new Set(BG_TOKENS);
  const ALIGN_SET = new Set(ALIGN_TOKENS);

  const DROP_SUBTREE_TAGS = new Set([
    'script', 'style', 'svg', 'iframe', 'object', 'embed',
    'form', 'meta', 'link', 'noscript', 'template', 'math',
    'head', 'title', 'audio', 'video', 'canvas', 'applet', 'base'
  ]);

  const VOID_TAGS = new Set(['br', 'hr', 'img']);

  const ALLOWED_TAGS = new Set([
    'p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'hr',
    'strong', 'em', 'u', 'del', 'code', 'pre', 'a', 'span', 'mark',
    'figure', 'figcaption', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br'
  ]);

  const TAG_ALIASES = {
    b: 'strong',
    i: 'em',
    s: 'del',
    strike: 'del',
    h4: 'h3',
    h5: 'h3',
    h6: 'h3'
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function unescapeHtml(str) {
    return String(str ?? '')
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);/g, (_, dec) => {
        const cp = parseInt(dec, 10);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
      })
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&');
  }

  function stripControlChars(str) {
    return String(str ?? '').replace(/[\x00-\x1f\x7f]/g, '');
  }

  function isSafeLinkUrl(rawUrl) {
    const cleaned = stripControlChars(unescapeHtml(rawUrl)).trim();
    if (!cleaned) return false;
    return /^(https?:\/\/|mailto:|ssh:\/\/)/i.test(cleaned);
  }

  /**
   * Normalize a portable workspace asset path to strict POSIX "assets/...".
   * Precedence: strip leading ./ or ../ segments ONLY when immediately preceding
   * a leading "assets/" prefix, then reject any remaining "..", backslashes,
   * drive letters, UNC paths, or non-assets/ schemes.
   */
  function normalizeAssetPath(rawPath) {
    const raw = stripControlChars(unescapeHtml(rawPath)).trim();
    if (!raw) return null;
    if (/^(blob:|data:|javascript:|vbscript:|file:|https?:)/i.test(raw)) return null;
    if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('\\\\') || raw.includes('\\')) return null;

    const stripped = raw.replace(/^(?:\.\.?\/)+(?=assets\/)/, '');
    if (!stripped.startsWith('assets/')) return null;

    const subpath = stripped.slice('assets/'.length);
    if (!subpath || subpath.startsWith('/') || subpath.includes('..') || /[\s"'<>]/.test(subpath)) {
      return null;
    }

    const parts = subpath.split('/').filter(Boolean);
    if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) {
      return null;
    }
    if (/\.svg$/i.test(parts[parts.length - 1])) {
      return null;
    }
    return `assets/${parts.join('/')}`;
  }

  function isSvgBlobOrText(mimeType, headText = '') {
    const mime = String(mimeType || '').toLowerCase();
    if (mime.includes('svg')) return true;
    const head = String(headText || '').trim().toLowerCase();
    if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) {
      return true;
    }
    return false;
  }

  function clampIntAttr(val, min, max) {
    const n = parseInt(String(val ?? ''), 10);
    if (!Number.isFinite(n) || n < min) return null;
    return Math.min(n, max);
  }

  function parseTagAttributes(attrString) {
    const attrs = {};
    const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = re.exec(attrString)) !== null) {
      const key = m[1].toLowerCase();
      const val = m[2] ?? m[3] ?? m[4] ?? '';
      attrs[key] = unescapeHtml(val);
    }
    return attrs;
  }

  function classifyImageSource(src, warnings, dataImages) {
    const raw = stripControlChars(String(src || '')).trim();
    if (!raw) return null;

    if (/^data:image\//i.test(raw)) {
      if (/^data:image\/svg\+xml/i.test(raw)) {
        warnings.push('Blocked pasted SVG data image for security reasons.');
        return null;
      }
      const idx = dataImages.length;
      dataImages.push(raw);
      return { kind: 'data-image', idx };
    }

    if (/^(file:|\/\/|\\\\|[a-zA-Z]:[\\/])/i.test(raw)) {
      warnings.push('Skipped local file:// or OS path image reference; paste or drop the image file directly instead.');
      return null;
    }

    if (/^https?:\/\//i.test(raw)) {
      warnings.push('Blocked remote http(s) image reference to keep notes 100% offline.');
      return null;
    }

    const norm = normalizeAssetPath(raw);
    if (!norm) {
      warnings.push('Removed unsupported or unsafe image source.');
      return null;
    }
    return { kind: 'asset', path: norm };
  }

  function renderSanitizedImg(attrs, warnings, dataImages) {
    const rawSrc = attrs['data-asset-src'] || attrs.src || '';
    const classified = classifyImageSource(rawSrc, warnings, dataImages);
    if (!classified) return '';
    if (classified.kind === 'data-image') {
      return `<span data-pasted-data-img="${classified.idx}"></span>`;
    }

    const outAttrs = [`data-asset-src="${escapeHtml(classified.path)}"`];
    const alt = stripControlChars(attrs.alt || 'image').trim() || 'image';
    outAttrs.push(`alt="${escapeHtml(alt)}"`);

    const w = clampIntAttr(attrs.width, 60, 2400);
    if (w) outAttrs.push(`width="${w}"`);
    const dw = clampIntAttr(attrs['data-w'], 1, 16000);
    if (dw) outAttrs.push(`data-w="${dw}"`);
    const dh = clampIntAttr(attrs['data-h'], 1, 16000);
    if (dh) outAttrs.push(`data-h="${dh}"`);

    return `<img ${outAttrs.join(' ')}>`;
  }

  /**
   * Browser DOMParser sanitizer (strict per-tag allowlist, zero untrusted id/class/style/contenteditable).
   */
  function sanitizeWithDomParser(rawHtml) {
    const warnings = [];
    const dataImages = [];
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(rawHtml || ''), 'text/html');

    const serializeNode = (node) => {
      if (!node) return '';
      if (node.nodeType === 3) {
        return escapeHtml(node.nodeValue || '');
      }
      if (node.nodeType !== 1) return '';

      let tag = node.tagName.toLowerCase();
      if (DROP_SUBTREE_TAGS.has(tag)) return '';
      if (TAG_ALIASES[tag]) tag = TAG_ALIASES[tag];

      const rawAttrs = {};
      for (const attr of Array.from(node.attributes || [])) {
        rawAttrs[attr.name.toLowerCase()] = attr.value;
      }

      if (tag === 'img') {
        return renderSanitizedImg(rawAttrs, warnings, dataImages);
      }

      const inner = Array.from(node.childNodes || []).map(serializeNode).join('');

      if (!ALLOWED_TAGS.has(tag)) {
        if (tag === 'div' || tag === 'section' || tag === 'article') {
          if (!inner.trim()) return '';
          // If div already contains block children, unwrap; else wrap as paragraph
          if (/<(?:p|h[1-3]|ul|ol|blockquote|pre|table|figure|hr)\b/i.test(inner)) {
            return inner;
          }
          return `<p>${inner}</p>`;
        }
        return inner;
      }

      if (VOID_TAGS.has(tag)) {
        return `<${tag}>`;
      }

      if (tag === 'a') {
        const href = stripControlChars(rawAttrs.href || '').trim();
        if (!isSafeLinkUrl(href)) return inner;
        return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
      }

      if (tag === 'span') {
        const fg = String(rawAttrs['data-fg'] || '').trim().toLowerCase();
        if (!FG_SET.has(fg)) return inner;
        return `<span data-fg="${fg}">${inner}</span>`;
      }

      if (tag === 'mark') {
        const bg = String(rawAttrs['data-bg'] || 'yellow').trim().toLowerCase();
        const safeBg = BG_SET.has(bg) ? bg : 'yellow';
        return `<mark data-bg="${safeBg}">${inner}</mark>`;
      }

      if (tag === 'figure') {
        const align = String(rawAttrs['data-align'] || 'center').trim().toLowerCase();
        const safeAlign = ALIGN_SET.has(align) ? align : 'center';
        return `<figure data-align="${safeAlign}">${inner}</figure>`;
      }

      if (tag === 'ol') {
        const start = clampIntAttr(rawAttrs.start, 2, 9999);
        return start ? `<ol start="${start}">${inner}</ol>` : `<ol>${inner}</ol>`;
      }

      if (tag === 'li') {
        const dc = String(rawAttrs['data-checked'] || '').toLowerCase();
        if (dc === 'true' || dc === 'false') {
          return `<li data-checked="${dc}">${inner}</li>`;
        }
        return `<li>${inner}</li>`;
      }

      return `<${tag}>${inner}</${tag}>`;
    };

    const html = Array.from(doc.body.childNodes || []).map(serializeNode).join('');
    return { html, warnings, dataImages };
  }

  /**
   * Zero-dependency pure-JS tokenizer/tree sanitizer fallback (used in bare Node vm smoke tests).
   */
  function sanitizeWithPureTokenizer(rawHtml) {
    const warnings = [];
    const dataImages = [];
    let src = String(rawHtml || '');

    // Strip HTML comments first
    src = src.replace(/<!--[\s\S]*?-->/g, '');

    const out = [];
    const stack = []; // { tag, emitClose }
    const dropStack = []; // tags whose entire subtrees are dropped

    const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>|([^<]+)/g;
    let m;

    while ((m = tokenRe.exec(src)) !== null) {
      if (m[4] !== undefined) {
        if (dropStack.length === 0) {
          out.push(escapeHtml(unescapeHtml(m[4])));
        }
        continue;
      }

      const isClose = m[1] === '/';
      let tag = m[2].toLowerCase();
      const attrRaw = m[3] || '';
      const selfClosing = /\/\s*$/.test(attrRaw);

      if (DROP_SUBTREE_TAGS.has(tag)) {
        if (!isClose && !selfClosing) {
          dropStack.push(tag);
        } else if (isClose) {
          const idx = dropStack.lastIndexOf(tag);
          if (idx >= 0) dropStack.splice(idx);
        }
        continue;
      }

      if (dropStack.length > 0) continue;

      if (TAG_ALIASES[tag]) tag = TAG_ALIASES[tag];

      if (isClose) {
        for (let i = stack.length - 1; i >= 0; i -= 1) {
          if (stack[i].tag === tag) {
            for (let j = stack.length - 1; j >= i; j -= 1) {
              if (stack[j].emitClose) out.push(`</${stack[j].tag}>`);
            }
            stack.splice(i);
            break;
          }
        }
        continue;
      }

      const attrs = parseTagAttributes(attrRaw);

      if (tag === 'img') {
        const imgHtml = renderSanitizedImg(attrs, warnings, dataImages);
        if (imgHtml) out.push(imgHtml);
        continue;
      }

      if (VOID_TAGS.has(tag)) {
        out.push(`<${tag}>`);
        continue;
      }

      if (!ALLOWED_TAGS.has(tag)) {
        if (!selfClosing) stack.push({ tag, emitClose: false });
        continue;
      }

      if (tag === 'a') {
        const href = stripControlChars(attrs.href || '').trim();
        if (isSafeLinkUrl(href)) {
          out.push(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">`);
          if (!selfClosing) stack.push({ tag: 'a', emitClose: true });
          else out.push('</a>');
        } else if (!selfClosing) {
          stack.push({ tag: 'a', emitClose: false });
        }
        continue;
      }

      if (tag === 'span') {
        const fg = String(attrs['data-fg'] || '').trim().toLowerCase();
        if (FG_SET.has(fg)) {
          out.push(`<span data-fg="${fg}">`);
          if (!selfClosing) stack.push({ tag: 'span', emitClose: true });
          else out.push('</span>');
        } else if (!selfClosing) {
          stack.push({ tag: 'span', emitClose: false });
        }
        continue;
      }

      if (tag === 'mark') {
        const bg = String(attrs['data-bg'] || 'yellow').trim().toLowerCase();
        const safeBg = BG_SET.has(bg) ? bg : 'yellow';
        out.push(`<mark data-bg="${safeBg}">`);
        if (!selfClosing) stack.push({ tag: 'mark', emitClose: true });
        else out.push('</mark>');
        continue;
      }

      if (tag === 'figure') {
        const align = String(attrs['data-align'] || 'center').trim().toLowerCase();
        const safeAlign = ALIGN_SET.has(align) ? align : 'center';
        out.push(`<figure data-align="${safeAlign}">`);
        if (!selfClosing) stack.push({ tag: 'figure', emitClose: true });
        else out.push('</figure>');
        continue;
      }

      if (tag === 'ol') {
        const start = clampIntAttr(attrs.start, 2, 9999);
        out.push(start ? `<ol start="${start}">` : '<ol>');
        if (!selfClosing) stack.push({ tag: 'ol', emitClose: true });
        else out.push('</ol>');
        continue;
      }

      if (tag === 'li') {
        const dc = String(attrs['data-checked'] || '').toLowerCase();
        if (dc === 'true' || dc === 'false') {
          out.push(`<li data-checked="${dc}">`);
        } else {
          out.push('<li>');
        }
        if (!selfClosing) stack.push({ tag: 'li', emitClose: true });
        else out.push('</li>');
        continue;
      }

      out.push(`<${tag}>`);
      if (!selfClosing) stack.push({ tag, emitClose: true });
      else out.push(`</${tag}>`);
    }

    while (stack.length > 0) {
      const top = stack.pop();
      if (top.emitClose) out.push(`</${top.tag}>`);
    }

    return { html: out.join(''), warnings, dataImages };
  }

  function sanitizeHtml(rawHtml) {
    if (typeof DOMParser !== 'undefined') {
      try {
        return sanitizeWithDomParser(rawHtml);
      } catch (_) {}
    }
    return sanitizeWithPureTokenizer(rawHtml);
  }

  /**
   * Hard pre-write guard: reject any blob:, data:image/, javascript:, file://,
   * or OS absolute paths inside Markdown image/link targets outside fenced code blocks.
   */
  function assertCleanMarkdownForDisk(mdText) {
    const lines = String(mdText ?? '').replace(/\r\n?/g, '\n').split('\n');
    let inFence = false;
    let fenceCloseRe = null;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!inFence) {
        const fm = line.match(/^(`{3,})[a-zA-Z0-9_-]*\s*$/);
        if (fm) {
          inFence = true;
          fenceCloseRe = new RegExp(`^${fm[1]}\\s*$`);
          continue;
        }
      } else {
        if (fenceCloseRe && fenceCloseRe.test(line)) {
          inFence = false;
          fenceCloseRe = null;
        }
        continue;
      }

      // Check Markdown image & link targets: ![alt](target) or [label](target)
      const mdLinkRe = /!?\[[^\]]*\]\(([^)\s]+)/g;
      let lm;
      while ((lm = mdLinkRe.exec(line)) !== null) {
        const target = stripControlChars(lm[1]).trim();
        if (/^(blob:|data:image\/|javascript:|file:\/\/|[a-zA-Z]:\\|\\\\)/i.test(target)) {
          throw new Error(`Blocked unsafe URL/path in Markdown before disk write: "${target.slice(0, 48)}"`);
        }
      }

      // Check HTML <img ... src="..."> and <a ... href="...">
      const htmlAttrRe = /<(?:img|a)\b[^>]*\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
      let hm;
      while ((hm = htmlAttrRe.exec(line)) !== null) {
        const target = stripControlChars(hm[1] ?? hm[2] ?? '').trim();
        if (/^(blob:|data:image\/|javascript:|file:\/\/|[a-zA-Z]:\\|\\\\)/i.test(target)) {
          throw new Error(`Blocked unsafe HTML URL/path before disk write: "${target.slice(0, 48)}"`);
        }
      }
    }
    return true;
  }

  window.NotesSchema = Object.freeze({
    FG_TOKENS,
    BG_TOKENS,
    ALIGN_TOKENS,
    escapeHtml,
    unescapeHtml,
    normalizeAssetPath,
    isSafeLinkUrl,
    isSvgBlobOrText,
    sanitizeHtml,
    sanitizeWithPureTokenizer,
    assertCleanMarkdownForDisk
  });
})();
