(() => {
  'use strict';

  const MAX_UNDO_SNAPSHOTS = 50;
  const UNDO_TYPING_DEBOUNCE_MS = 350;

  const SLASH_ITEMS = [
    { type: 'p', icon: 'Aa', label: 'Text', desc: 'Plain paragraph block', keywords: 'text paragraph p normal' },
    { type: 'h1', icon: 'H1', label: 'Heading 1', desc: 'Large section heading', keywords: 'h1 heading title' },
    { type: 'h2', icon: 'H2', label: 'Heading 2', desc: 'Medium section heading', keywords: 'h2 heading subtitle' },
    { type: 'h3', icon: 'H3', label: 'Heading 3', desc: 'Small section heading', keywords: 'h3 heading' },
    { type: 'checklist', icon: '[ ]', label: 'To-do list', desc: 'Interactive checklist item', keywords: 'todo checkbox task check checklist' },
    { type: 'ul', icon: '•', label: 'Bulleted list', desc: 'Simple bullet list', keywords: 'bullet list ul' },
    { type: 'ol', icon: '1.', label: 'Numbered list', desc: 'Ordered numbered list', keywords: 'numbered ordered list ol' },
    { type: 'code', icon: '</>', label: 'Code block', desc: 'Syntax-highlighted snippet with Copy', keywords: 'code snippet bash terminal' },
    { type: 'blockquote', icon: '❝', label: 'Quote / Callout', desc: 'Highlight a note or warning', keywords: 'quote callout note blockquote' },
    { type: 'table', icon: '⊞', label: 'Table', desc: 'Editable zebra-striped pipe table', keywords: 'table grid matrix' },
    { type: 'image', icon: '🖼', label: 'Image', desc: 'Insert image file into assets/', keywords: 'image photo screenshot picture img' },
    { type: 'hr', icon: '—', label: 'Divider', desc: 'Horizontal section rule', keywords: 'divider hr line separator' }
  ];

  const FG_SWATCHES = [
    { token: '', label: 'Default' },
    { token: 'red', label: 'Red' },
    { token: 'amber', label: 'Amber' },
    { token: 'green', label: 'Green' },
    { token: 'blue', label: 'Blue' },
    { token: 'purple', label: 'Purple' },
    { token: 'muted', label: 'Muted' }
  ];

  const BG_SWATCHES = [
    { token: '', label: 'None' },
    { token: 'yellow', label: 'Yellow' },
    { token: 'green', label: 'Green' },
    { token: 'blue', label: 'Blue' },
    { token: 'pink', label: 'Pink' },
    { token: 'amber', label: 'Amber' }
  ];

  function create({
    ribbonEl,
    editorRoot,
    titleInput,
    scrollEl,
    storage,
    kernel,
    getActiveContext,
    onDirty,
    onPendingDelta,
    onRequestSave
  }) {
    const Schema = window.NotesSchema;
    const Codec = window.NotesCodec;
    const Islands = window.NotesIslands;
    const Media = window.NotesMedia;

    let isComposing = false;
    let savedRange = null;
    let popoverEl = null;
    let slashState = null;
    let colorPickerEl = null;

    // 50-step Canonical Snapshot Undo/Redo Stack
    let undoStack = [];
    let undoIndex = -1;
    let undoTimer = null;
    let isRestoringUndo = false;

    const viewportLoader = Media.createViewportLoader({
      scrollEl,
      storage,
      maxActive: 28,
      concurrency: 4
    });

    const islandCallbacks = {
      copyText: (text, msg) => kernel.copyText(text, msg),
      onChange: (immediateSnapshot) => {
        notifyDirty(Boolean(immediateSnapshot));
      },
      onRemoveIsland: (islandEl) => {
        const nextFocus = islandEl.nextElementSibling || islandEl.previousElementSibling;
        islandEl.remove();
        Islands.ensureIslandGuardians(editorRoot);
        if (nextFocus && editorRoot.contains(nextFocus)) {
          placeCaretAtStart(nextFocus);
        }
        notifyDirty(true);
      },
      onExitAfter: (islandEl) => {
        let next = islandEl.nextElementSibling;
        if (!next || next.classList.contains('note-island') || next.tagName.toLowerCase() === 'hr') {
          next = document.createElement('p');
          next.innerHTML = '<br>';
          islandEl.insertAdjacentElement('afterend', next);
        }
        if (next.getAttribute('data-guardian') === 'true') {
          next.removeAttribute('data-guardian');
          next.classList.remove('note-guardian');
        }
        placeCaretAtStart(next);
        notifyDirty(true);
      },
      onSave: () => {
        if (onRequestSave) onRequestSave();
      }
    };

    const imageController = Media.attachImageController({
      editorRoot,
      storage,
      kernel,
      onMutate: (immediate) => notifyDirty(Boolean(immediate)),
      onRemoveFigure: (figEl) => {
        pushSnapshotNow();
        const next = figEl.nextElementSibling || figEl.previousElementSibling;
        figEl.remove();
        Islands.ensureIslandGuardians(editorRoot);
        if (next && editorRoot.contains(next)) {
          editorRoot.focus();
          placeCaretAtStart(next);
        } else if (editorRoot.firstElementChild) {
          editorRoot.focus();
          placeCaretAtStart(editorRoot.firstElementChild);
        }
        notifyDirty(true);
      }
    });

    // Hidden file picker for ribbon / slash Insert Image
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';
    fileInput.multiple = true;
    fileInput.className = 'hidden';
    ribbonEl.appendChild(fileInput);

    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files || []).filter((f) => f && f.type.startsWith('image/'));
      fileInput.value = '';
      if (files.length > 0) {
        ingestImagesAtCaret(files);
      }
    });

    // ------------------------------------------------------------------------
    // Caret & Selection Utilities (Structured Flow / Table / Code)
    // ------------------------------------------------------------------------

    function getTopLevelBlock(node) {
      let cur = node;
      while (cur && cur !== editorRoot) {
        if (cur.parentNode === editorRoot) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    function getClosestEditableBlock(node) {
      let cur = node && node.nodeType === 3 ? node.parentNode : node;
      while (cur && cur !== editorRoot) {
        if (cur.nodeType === 1) {
          const tag = cur.tagName.toLowerCase();
          if (tag === 'li' || tag === 'p' || tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'blockquote') {
            return cur;
          }
        }
        cur = cur.parentNode;
      }
      return getTopLevelBlock(node);
    }

    function placeCaretAtStart(el) {
      if (!el) return;
      editorRoot.focus();
      const range = document.createRange();
      if (el.tagName && el.tagName.toLowerCase() === 'li') {
        const chk = el.querySelector(':scope > span.note-check-box');
        if (chk) {
          range.setStartAfter(chk);
        } else {
          range.setStart(el, 0);
        }
      } else {
        range.setStart(el, 0);
      }
      range.collapse(true);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }

    function placeCaretAtEnd(el) {
      if (!el) return;
      editorRoot.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }

    function saveCurrentSelection() {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const r = sel.getRangeAt(0);
      if (editorRoot.contains(r.commonAncestorContainer)) {
        savedRange = r.cloneRange();
      }
    }

    function restoreSavedSelection() {
      if (!savedRange) return null;
      if (!editorRoot.contains(savedRange.startContainer) || !editorRoot.contains(savedRange.endContainer)) {
        savedRange = null;
        return null;
      }
      editorRoot.focus();
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(savedRange);
        return sel.getRangeAt(0);
      }
      return null;
    }

    function captureStructuredCaret() {
      const active = document.activeElement;
      if (active && active.tagName === 'TEXTAREA' && active.classList.contains('code-block-textarea')) {
        const island = active.closest('.note-code-island');
        const blockIdx = Array.from(editorRoot.children).indexOf(island);
        if (blockIdx >= 0) {
          return { kind: 'code', blockIdx, selStart: active.selectionStart || 0, selEnd: active.selectionEnd || 0 };
        }
      }

      if (active && active.classList && active.classList.contains('note-table-cell')) {
        const island = active.closest('.note-table-island');
        const blockIdx = Array.from(editorRoot.children).indexOf(island);
        const tr = active.closest('tr');
        const table = active.closest('table');
        if (blockIdx >= 0 && tr && table) {
          const allTrs = Array.from(table.querySelectorAll('tr'));
          const row = allTrs.indexOf(tr);
          const col = Array.from(tr.children).indexOf(active);
          const sel = window.getSelection();
          let charOffset = 0;
          if (sel && sel.rangeCount > 0 && active.contains(sel.anchorNode)) {
            const pre = document.createRange();
            pre.selectNodeContents(active);
            pre.setEnd(sel.anchorNode, sel.anchorOffset);
            charOffset = pre.toString().length;
          }
          return { kind: 'table', blockIdx, row, col, charOffset };
        }
      }

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !editorRoot.contains(sel.anchorNode)) {
        return null;
      }
      const topBlock = getTopLevelBlock(sel.anchorNode);
      const blockIdx = topBlock ? Array.from(editorRoot.children).indexOf(topBlock) : -1;
      if (blockIdx < 0) return null;

      let charOffset = 0;
      const walker = document.createTreeWalker(topBlock, NodeFilter.SHOW_TEXT);
      let tNode;
      while ((tNode = walker.nextNode())) {
        if (tNode === sel.anchorNode) {
          charOffset += sel.anchorOffset;
          break;
        }
        charOffset += (tNode.nodeValue || '').length;
      }
      return { kind: 'flow', blockIdx, charOffset };
    }

    function restoreStructuredCaret(caret) {
      if (!caret || typeof caret.blockIdx !== 'number') return;
      const target = editorRoot.children[caret.blockIdx];
      if (!target) return;

      if (caret.kind === 'code') {
        const ta = target.querySelector('textarea.code-block-textarea');
        if (ta) {
          target.classList.add('is-focused');
          ta.focus();
          const len = ta.value.length;
          ta.selectionStart = Math.min(len, caret.selStart || 0);
          ta.selectionEnd = Math.min(len, caret.selEnd || 0);
        }
        return;
      }

      if (caret.kind === 'table') {
        const trs = target.querySelectorAll('tr');
        const cell = trs[caret.row]?.children[caret.col];
        if (cell) {
          cell.focus();
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          let rem = caret.charOffset || 0;
          let tNode;
          while ((tNode = walker.nextNode())) {
            const len = (tNode.nodeValue || '').length;
            if (rem <= len) {
              const r = document.createRange();
              r.setStart(tNode, rem);
              r.collapse(true);
              const sel = window.getSelection();
              if (sel) { sel.removeAllRanges(); sel.addRange(r); }
              return;
            }
            rem -= len;
          }
          placeCaretAtEnd(cell);
        }
        return;
      }

      // Flow caret restoration via TreeWalker(SHOW_TEXT)
      editorRoot.focus();
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      let rem = caret.charOffset || 0;
      let tNode;
      while ((tNode = walker.nextNode())) {
        const len = (tNode.nodeValue || '').length;
        if (rem <= len) {
          const r = document.createRange();
          r.setStart(tNode, rem);
          r.collapse(true);
          const sel = window.getSelection();
          if (sel) { sel.removeAllRanges(); sel.addRange(r); }
          return;
        }
        rem -= len;
      }
      placeCaretAtStart(target);
    }

    // ------------------------------------------------------------------------
    // 50-Step Canonical Snapshot Undo / Redo Stack
    // ------------------------------------------------------------------------

    function pushSnapshotNow() {
      if (isRestoringUndo) return;
      if (undoTimer) {
        clearTimeout(undoTimer);
        undoTimer = null;
      }
      const snap = {
        pageTitle: titleInput ? titleInput.value : '',
        canonicalHtml: Islands.extractCanonicalSnapshotHtml(editorRoot),
        caret: captureStructuredCaret()
      };
      const cur = undoStack[undoIndex];
      if (cur && cur.pageTitle === snap.pageTitle && cur.canonicalHtml === snap.canonicalHtml) {
        return;
      }
      if (undoIndex < undoStack.length - 1) {
        undoStack = undoStack.slice(0, undoIndex + 1);
      }
      undoStack.push(snap);
      if (undoStack.length > MAX_UNDO_SNAPSHOTS) {
        undoStack.shift();
      }
      undoIndex = undoStack.length - 1;
      updateUndoButtons();
    }

    function scheduleTypingSnapshot() {
      if (isRestoringUndo) return;
      if (undoTimer) clearTimeout(undoTimer);
      undoTimer = setTimeout(() => {
        undoTimer = null;
        pushSnapshotNow();
      }, UNDO_TYPING_DEBOUNCE_MS);
    }

    function applySnapshot(index) {
      const snap = undoStack[index];
      if (!snap) return;
      isRestoringUndo = true;
      try {
        imageController.deselectFigure();
        closePopovers();
        if (titleInput) titleInput.value = snap.pageTitle;
        editorRoot.innerHTML = snap.canonicalHtml;
        rehydrateEditorRoot();
        restoreStructuredCaret(snap.caret);
        undoIndex = index;
        updateUndoButtons();
        if (onDirty) onDirty();
      } finally {
        isRestoringUndo = false;
      }
    }

    function undo() {
      if (undoTimer) {
        pushSnapshotNow();
      }
      if (undoIndex > 0) {
        applySnapshot(undoIndex - 1);
      }
    }

    function redo() {
      if (undoIndex < undoStack.length - 1) {
        applySnapshot(undoIndex + 1);
      }
    }

    function resetUndoStack() {
      if (undoTimer) {
        clearTimeout(undoTimer);
        undoTimer = null;
      }
      undoStack = [{
        pageTitle: titleInput ? titleInput.value : '',
        canonicalHtml: Islands.extractCanonicalSnapshotHtml(editorRoot),
        caret: null
      }];
      undoIndex = 0;
      updateUndoButtons();
    }

    function updateUndoButtons() {
      const undoBtn = ribbonEl.querySelector('[data-cmd="undo"]');
      const redoBtn = ribbonEl.querySelector('[data-cmd="redo"]');
      if (undoBtn) undoBtn.disabled = undoIndex <= 0;
      if (redoBtn) redoBtn.disabled = undoIndex >= undoStack.length - 1;
    }

    function rehydrateEditorRoot() {
      Islands.hydrateIslands(editorRoot, islandCallbacks);
      imageController.hydrateCaptions(editorRoot);
      viewportLoader.observeAll(editorRoot);
    }

    function notifyDirty(immediateSnapshot = false) {
      if (immediateSnapshot) pushSnapshotNow();
      else scheduleTypingSnapshot();
      if (onDirty) onDirty();
    }

    // ------------------------------------------------------------------------
    // Explicit DOM Range Inline Formatting (Zero document.execCommand)
    // ------------------------------------------------------------------------

    function getTextNodesInRange(range) {
      const nodes = [];
      const root = range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentNode;
      if (!root) return nodes;

      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (!n.nodeValue || n.nodeValue.length === 0) continue;
        if (n.parentElement && n.parentElement.closest('.note-island, .note-check-box')) continue;
        if (range.intersectsNode(n)) {
          nodes.push(n);
        }
      }
      return nodes;
    }

    function findMatchingAncestor(node, tagName, attrKey = null) {
      let cur = node && node.nodeType === 3 ? node.parentElement : node;
      while (cur && cur !== editorRoot) {
        if (cur.tagName.toLowerCase() === tagName) {
          if (!attrKey || cur.hasAttribute(attrKey)) return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    }

    function unwrapElement(el) {
      const parent = el.parentNode;
      if (!parent) return;
      while (el.firstChild) {
        parent.insertBefore(el.firstChild, el);
      }
      el.remove();
    }

    function toggleInlineFormat(tagName, attrObj = null) {
      const sel = window.getSelection();
      let range = (sel && sel.rangeCount > 0 && editorRoot.contains(sel.getRangeAt(0).commonAncestorContainer))
        ? sel.getRangeAt(0)
        : restoreSavedSelection();
      if (!range) return;

      const attrKey = attrObj ? Object.keys(attrObj)[0] : null;
      const attrVal = attrKey ? attrObj[attrKey] : null;

      if (range.collapsed) {
        // If inside matching tag and clearing/toggling, exit tag; otherwise do nothing destructive
        const anc = findMatchingAncestor(range.startContainer, tagName, attrKey);
        if (anc && (!attrVal || anc.getAttribute(attrKey) === attrVal)) {
          const after = document.createTextNode('\u200B');
          anc.insertAdjacentText('afterend', '');
          anc.parentNode.insertBefore(after, anc.nextSibling);
          const nextR = document.createRange();
          nextR.setStart(after, 1);
          nextR.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextR);
        }
        return;
      }

      pushSnapshotNow();
      const textNodes = getTextNodesInRange(range);
      if (textNodes.length === 0) return;

      // Determine whether all selected slices already carry the exact target format
      const allHaveFormat = textNodes.every((tn) => {
        const anc = findMatchingAncestor(tn, tagName, attrKey);
        if (!anc) return false;
        return !attrKey || !attrVal || anc.getAttribute(attrKey) === attrVal;
      });

      const createdNodes = [];
      for (const tn of textNodes) {
        // Skip formatting inside inline <code> unless toggling <code> itself
        if (tagName !== 'code' && findMatchingAncestor(tn, 'code')) continue;

        let targetNode = tn;
        const isStart = tn === range.startContainer;
        const isEnd = tn === range.endContainer;
        let startOff = isStart ? range.startOffset : 0;
        let endOff = isEnd ? range.endOffset : tn.nodeValue.length;

        if (endOff <= startOff) continue;
        if (endOff < targetNode.nodeValue.length) {
          targetNode.splitText(endOff);
        }
        if (startOff > 0) {
          targetNode = targetNode.splitText(startOff);
        }

        const existingAnc = findMatchingAncestor(targetNode, tagName, attrKey);

        if (allHaveFormat || (attrKey && !attrVal)) {
          // Remove format (if element wraps only this slice, unwrap cleanly; else split parent)
          if (existingAnc) {
            if (existingAnc.textContent === targetNode.nodeValue) {
              unwrapElement(existingAnc);
              createdNodes.push(targetNode);
            } else {
              // Extract targetNode out by cloning wrapper around before/after siblings
              const parent = existingAnc.parentNode;
              const beforeRange = document.createRange();
              beforeRange.setStart(existingAnc, 0);
              beforeRange.setEndBefore(targetNode);
              const afterRange = document.createRange();
              afterRange.setStartAfter(targetNode);
              afterRange.setEnd(existingAnc, existingAnc.childNodes.length);

              const beforeFrag = beforeRange.extractContents();
              const afterFrag = afterRange.extractContents();
              if (beforeFrag.textContent.length > 0) {
                const bClone = existingAnc.cloneNode(false);
                bClone.appendChild(beforeFrag);
                parent.insertBefore(bClone, existingAnc);
              }
              parent.insertBefore(targetNode, existingAnc);
              if (afterFrag.textContent.length > 0) {
                const aClone = existingAnc.cloneNode(false);
                aClone.appendChild(afterFrag);
                parent.insertBefore(aClone, existingAnc);
              }
              existingAnc.remove();
              createdNodes.push(targetNode);
            }
          }
        } else {
          // Replace conflicting token on same tag instead of nesting <span data-fg><span data-fg>>
          if (existingAnc && attrKey && attrVal) {
            if (existingAnc.textContent === targetNode.nodeValue) {
              existingAnc.setAttribute(attrKey, attrVal);
              createdNodes.push(existingAnc);
              continue;
            }
          }
          const wrap = document.createElement(tagName);
          if (attrKey && attrVal) wrap.setAttribute(attrKey, attrVal);
          targetNode.parentNode.insertBefore(wrap, targetNode);
          wrap.appendChild(targetNode);
          createdNodes.push(wrap);
        }
      }

      if (createdNodes.length > 0 && sel) {
        const nextRange = document.createRange();
        nextRange.setStartBefore(createdNodes[0]);
        nextRange.setEndAfter(createdNodes[createdNodes.length - 1]);
        sel.removeAllRanges();
        sel.addRange(nextRange);
        savedRange = nextRange.cloneRange();
      }
      notifyDirty(true);
    }

    function insertLinkAtSelection() {
      const sel = window.getSelection();
      let range = (sel && sel.rangeCount > 0 && editorRoot.contains(sel.getRangeAt(0).commonAncestorContainer))
        ? sel.getRangeAt(0)
        : restoreSavedSelection();
      if (!range) return;

      const selectedText = range.toString().trim();
      const rawUrl = prompt('Enter URL (https://, http://, mailto:, or ssh://):', 'https://');
      if (!rawUrl) return;
      const trimmed = rawUrl.trim();
      if (!Schema.isSafeLinkUrl(trimmed)) {
        kernel.toast('Only https://, http://, mailto:, and ssh:// links are allowed.', 'warning');
        return;
      }

      pushSnapshotNow();
      range.deleteContents();
      const a = document.createElement('a');
      a.href = trimmed;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = selectedText || trimmed;
      range.insertNode(a);
      const nextR = document.createRange();
      nextR.setStartAfter(a);
      nextR.collapse(true);
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(nextR);
      }
      notifyDirty(true);
    }

    // ------------------------------------------------------------------------
    // Unified Block Conversion & Insertion (Ribbon + '/' Slash + Markdown Shortcuts)
    // ------------------------------------------------------------------------

    function insertOrConvertBlock(type, payload = {}) {
      closePopovers();
      const sel = window.getSelection();
      let range = (sel && sel.rangeCount > 0 && editorRoot.contains(sel.getRangeAt(0).commonAncestorContainer))
        ? sel.getRangeAt(0)
        : restoreSavedSelection();

      let currentTop = range ? getTopLevelBlock(range.startContainer) : null;
      if (!currentTop) {
        currentTop = editorRoot.lastElementChild;
      }

      if (type === 'image') {
        fileInput.click();
        return;
      }

      pushSnapshotNow();

      const insertAfterOrReplace = (newEl) => {
        const isCurrentEmptyPara = currentTop &&
          currentTop.tagName.toLowerCase() === 'p' &&
          (currentTop.textContent || '').trim() === '';
        if (isCurrentEmptyPara) {
          currentTop.replaceWith(newEl);
        } else if (currentTop) {
          currentTop.insertAdjacentElement('afterend', newEl);
        } else {
          editorRoot.appendChild(newEl);
        }
        Islands.ensureIslandGuardians(editorRoot);
      };

      if (type === 'hr') {
        const hr = document.createElement('hr');
        insertAfterOrReplace(hr);
        const after = hr.nextElementSibling;
        if (after) placeCaretAtStart(after);
        notifyDirty(true);
        return;
      }

      if (type === 'code') {
        const island = Islands.createCodeIsland({ lang: payload.lang || 'bash', code: payload.code || '' }, islandCallbacks);
        insertAfterOrReplace(island);
        island.classList.add('is-focused');
        const ta = island.querySelector('textarea.code-block-textarea');
        if (ta) ta.focus();
        notifyDirty(true);
        return;
      }

      if (type === 'table') {
        const island = Islands.createTableIsland({ rows: payload.rows }, islandCallbacks);
        insertAfterOrReplace(island);
        const firstCell = island.querySelector('th, td');
        if (firstCell) firstCell.focus();
        notifyDirty(true);
        return;
      }

      // Flow block conversions: p, h1, h2, h3, blockquote, ul, ol, checklist
      const targetEl = range ? getClosestEditableBlock(range.startContainer) : currentTop;
      const getOwnInnerHtml = (nodeEl) => {
        if (!nodeEl || nodeEl.classList.contains('note-island')) return '';
        const clone = nodeEl.cloneNode(true);
        clone.querySelectorAll('span.note-check-box, ul, ol').forEach((n) => n.remove());
        return clone.innerHTML.trim();
      };
      const existingHtml = getOwnInnerHtml(targetEl);
      const safeInner = (payload.clearText ? '' : existingHtml) || '<br>';

      if (type === 'ul' || type === 'ol' || type === 'checklist') {
        const listTag = type === 'ol' ? 'ol' : 'ul';
        const isChecklist = type === 'checklist';
        const li = document.createElement('li');
        if (isChecklist) li.setAttribute('data-checked', payload.checked ? 'true' : 'false');
        li.innerHTML = safeInner;

        // If converting a paragraph directly below an identical list, merge into that list (Notion-style)
        const prevSib = (currentTop && (!targetEl || targetEl.tagName.toLowerCase() !== 'li'))
          ? currentTop.previousElementSibling
          : null;
        const canMergePrev = prevSib &&
          prevSib.tagName.toLowerCase() === listTag &&
          (isChecklist ? prevSib.classList.contains('note-checklist') : !prevSib.classList.contains('note-checklist')) &&
          currentTop && !currentTop.classList.contains('note-island');

        if (canMergePrev) {
          prevSib.appendChild(li);
          currentTop.remove();
        } else {
          const list = document.createElement(listTag);
          if (isChecklist) list.className = 'note-checklist';
          list.appendChild(li);
          if (targetEl && targetEl.tagName.toLowerCase() === 'li' && targetEl.parentElement) {
            targetEl.parentElement.replaceWith(list);
          } else if (currentTop && !currentTop.classList.contains('note-island')) {
            currentTop.replaceWith(list);
          } else {
            editorRoot.appendChild(list);
          }
        }
        Islands.hydrateChecklists(editorRoot, islandCallbacks);
        if (payload.caretPosition === 'start') placeCaretAtStart(li);
        else placeCaretAtEnd(li);
        notifyDirty(true);
        return;
      }

      // p, h1, h2, h3, blockquote
      const el = document.createElement(type);
      el.innerHTML = safeInner;
      if (targetEl && targetEl.tagName.toLowerCase() === 'li' && targetEl.parentElement) {
        const parentList = targetEl.parentElement;
        const parentTag = parentList.tagName.toLowerCase();
        const isChecklist = parentTag === 'ul' && parentList.classList.contains('note-checklist');

        // Split parentList IN PLACE around targetEl (instead of moving el to end of list)
        const directLis = Array.from(parentList.children).filter((c) => c.tagName && c.tagName.toLowerCase() === 'li');
        const liIdx = directLis.indexOf(targetEl);
        const trailingLis = liIdx >= 0 ? directLis.slice(liIdx + 1) : [];
        const nestedLists = Array.from(targetEl.children).filter((c) => {
          const ct = c.tagName && c.tagName.toLowerCase();
          return ct === 'ul' || ct === 'ol';
        });

        // Remove targetEl from parentList
        targetEl.remove();

        // Determine insertion anchor for el
        let anchorAfter = null;
        if (parentList.children.length === 0) {
          parentList.replaceWith(el);
          anchorAfter = el;
        } else {
          parentList.insertAdjacentElement('afterend', el);
          anchorAfter = el;
        }

        // Preserve any nested child lists right after el
        nestedLists.forEach((sub) => {
          anchorAfter.insertAdjacentElement('afterend', sub);
          anchorAfter = sub;
        });

        // Move trailing sibling <li>s into a continuation list right after el
        if (trailingLis.length > 0) {
          const contList = document.createElement(parentTag);
          if (isChecklist) contList.className = 'note-checklist';
          trailingLis.forEach((tLi) => contList.appendChild(tLi));
          anchorAfter.insertAdjacentElement('afterend', contList);
        }
      } else if (currentTop && !currentTop.classList.contains('note-island')) {
        currentTop.replaceWith(el);
      } else {
        editorRoot.appendChild(el);
      }
      if (payload.caretPosition === 'start') placeCaretAtStart(el);
      else placeCaretAtEnd(el);
      notifyDirty(true);
    }

    // ------------------------------------------------------------------------
    // Sticky OneNote Formatting Ribbon
    // ------------------------------------------------------------------------

    function buildRibbon() {
      const currentFmt = (storage.getSettings().notesImageFormat || 'webp').toLowerCase();
      ribbonEl.innerHTML = `
        <div class="notes-ribbon-group">
          <button type="button" class="ribbon-btn" data-cmd="undo" title="Undo (Ctrl+Z)" disabled>&#8630;</button>
          <button type="button" class="ribbon-btn" data-cmd="redo" title="Redo (Ctrl+Y)" disabled>&#8631;</button>
        </div>
        <span class="ribbon-sep"></span>
        <div class="notes-ribbon-group">
          <select class="ribbon-select" data-ribbon-block title="Block Style" aria-label="Block Style">
            <option value="p">Normal</option>
            <option value="h1">Heading 1</option>
            <option value="h2">Heading 2</option>
            <option value="h3">Heading 3</option>
            <option value="blockquote">Quote / Callout</option>
          </select>
        </div>
        <span class="ribbon-sep"></span>
        <div class="notes-ribbon-group">
          <button type="button" class="ribbon-btn" data-cmd="bold" title="Bold (Ctrl+B)"><strong>B</strong></button>
          <button type="button" class="ribbon-btn" data-cmd="italic" title="Italic (Ctrl+I)"><em>I</em></button>
          <button type="button" class="ribbon-btn" data-cmd="underline" title="Underline (Ctrl+U)"><u>U</u></button>
          <button type="button" class="ribbon-btn" data-cmd="strike" title="Strikethrough"><s>S</s></button>
          <button type="button" class="ribbon-btn mono" data-cmd="inline-code" title="Inline Code (Ctrl+E)">&lt;&gt;</button>
          <button type="button" class="ribbon-btn" data-cmd="link" title="Insert Link">Link</button>
        </div>
        <span class="ribbon-sep"></span>
        <div class="notes-ribbon-group">
          <button type="button" class="ribbon-btn" data-picker="fg" title="Text Color (Light/Dark safe)">A<span class="ribbon-color-bar fg"></span></button>
          <button type="button" class="ribbon-btn" data-picker="bg" title="Highlight Color (Light/Dark safe)">HL<span class="ribbon-color-bar bg"></span></button>
        </div>
        <span class="ribbon-sep"></span>
        <div class="notes-ribbon-group">
          <button type="button" class="ribbon-btn" data-insert="ul" title="Bulleted List">&bull; List</button>
          <button type="button" class="ribbon-btn" data-insert="ol" title="Numbered List">1. List</button>
          <button type="button" class="ribbon-btn" data-insert="checklist" title="Checklist">[ ] Todo</button>
          <button type="button" class="ribbon-btn" data-insert="table" title="Insert Table">Table</button>
          <button type="button" class="ribbon-btn" data-insert="code" title="Insert Code Block">Code</button>
          <button type="button" class="ribbon-btn" data-insert="hr" title="Insert Divider">&mdash;</button>
          <button type="button" class="ribbon-btn" data-insert="image" title="Insert Image File">Image</button>
        </div>
        <div class="notes-ribbon-group ribbon-right">
          <button type="button" class="ribbon-btn ribbon-fmt-pill" data-cmd="toggle-img-fmt" title="Toggle pasted screenshot compression (WebP 0.85 vs Lossless PNG)">${currentFmt === 'png' ? 'PNG Lossless' : 'WebP 85%'}</button>
        </div>
      `;
      ribbonEl.appendChild(fileInput);

      // Save selection before ribbon buttons/selects take focus
      ribbonEl.addEventListener('mousedown', (e) => {
        saveCurrentSelection();
        if (e.target.closest('button')) {
          e.preventDefault();
        }
      });

      const blockSelect = ribbonEl.querySelector('[data-ribbon-block]');
      blockSelect.addEventListener('change', () => {
        insertOrConvertBlock(blockSelect.value);
      });

      ribbonEl.addEventListener('click', (e) => {
        const cmdBtn = e.target.closest('[data-cmd]');
        if (cmdBtn) {
          const cmd = cmdBtn.dataset.cmd;
          if (cmd === 'undo') undo();
          else if (cmd === 'redo') redo();
          else if (cmd === 'bold') toggleInlineFormat('strong');
          else if (cmd === 'italic') toggleInlineFormat('em');
          else if (cmd === 'underline') toggleInlineFormat('u');
          else if (cmd === 'strike') toggleInlineFormat('del');
          else if (cmd === 'inline-code') toggleInlineFormat('code');
          else if (cmd === 'link') insertLinkAtSelection();
          else if (cmd === 'toggle-img-fmt') {
            const cur = (storage.getSettings().notesImageFormat || 'webp').toLowerCase();
            const next = cur === 'png' ? 'webp' : 'png';
            storage.updateSettings({ notesImageFormat: next });
            syncFormatToggle();
            kernel.toast(`Screenshot paste format set to ${next === 'png' ? 'Lossless PNG' : 'WebP (85%, max 2560px)'}`, 'info');
          }
          return;
        }

        const pickerBtn = e.target.closest('[data-picker]');
        if (pickerBtn) {
          openColorPicker(pickerBtn.dataset.picker, pickerBtn);
          return;
        }

        const insertBtn = e.target.closest('[data-insert]');
        if (insertBtn) {
          insertOrConvertBlock(insertBtn.dataset.insert);
        }
      });
    }

    function syncFormatToggle() {
      const btn = ribbonEl.querySelector('[data-cmd="toggle-img-fmt"]');
      if (!btn) return;
      const cur = (storage.getSettings().notesImageFormat || 'webp').toLowerCase();
      btn.textContent = cur === 'png' ? 'PNG Lossless' : 'WebP 85%';
      btn.classList.toggle('is-png', cur === 'png');
    }

    function closeColorPicker() {
      if (colorPickerEl) {
        colorPickerEl.remove();
        colorPickerEl = null;
      }
    }

    function openColorPicker(kind, anchorBtn) {
      const wasSame = colorPickerEl && colorPickerEl.dataset.kind === kind;
      closeColorPicker();
      if (wasSame) return;

      const pop = document.createElement('div');
      pop.className = 'note-color-popover';
      pop.dataset.kind = kind;
      const swatches = kind === 'fg' ? FG_SWATCHES : BG_SWATCHES;
      pop.innerHTML = `<div class="note-color-title">${kind === 'fg' ? 'Text Color' : 'Highlight'}</div>`;

      const grid = document.createElement('div');
      grid.className = 'note-color-grid';
      for (const sw of swatches) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'note-color-swatch';
        b.title = sw.label;
        if (kind === 'fg') {
          b.innerHTML = `<span ${sw.token ? `data-fg="${sw.token}"` : ''}>A</span>`;
        } else {
          b.innerHTML = `<mark ${sw.token ? `data-bg="${sw.token}"` : 'class="swatch-none"'}>Aa</mark>`;
        }
        b.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          closeColorPicker();
          if (kind === 'fg') {
            toggleInlineFormat('span', { 'data-fg': sw.token });
          } else {
            toggleInlineFormat('mark', { 'data-bg': sw.token });
          }
        });
        grid.appendChild(b);
      }
      pop.appendChild(grid);

      const rect = anchorBtn.getBoundingClientRect();
      pop.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - 220))}px`;
      pop.style.top = `${rect.bottom + 6}px`;
      document.body.appendChild(pop);
      colorPickerEl = pop;
    }

    // ------------------------------------------------------------------------
    // '/' Slash Command Palette (CJK IME-safe, auto-dismisses /etc/nginx)
    // ------------------------------------------------------------------------

    function closeSlashMenu() {
      if (popoverEl) {
        popoverEl.remove();
        popoverEl = null;
      }
      slashState = null;
    }

    function closePopovers() {
      closeSlashMenu();
      closeColorPicker();
    }

    function openSlashMenu(blockEl, query) {
      const q = String(query || '').toLowerCase();
      const filtered = SLASH_ITEMS.filter((item) =>
        !q || item.label.toLowerCase().includes(q) || item.keywords.includes(q)
      );
      if (filtered.length === 0) {
        // Immediately dismiss on non-matching paths like /etc/nginx so Enter works normally
        closeSlashMenu();
        return;
      }

      const prevIdx = slashState && slashState.blockEl === blockEl ? slashState.activeIndex : 0;
      const activeIndex = Math.min(prevIdx, filtered.length - 1);

      closeSlashMenu();
      const pop = document.createElement('div');
      pop.className = 'notion-popover';

      let rect = blockEl.getBoundingClientRect();
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const rRect = sel.getRangeAt(0).getBoundingClientRect();
        if (rRect && (rRect.width > 0 || rRect.height > 0 || rRect.top > 0)) {
          rect = rRect;
        }
      }
      const left = Math.max(12, Math.min(rect.left + 8, window.innerWidth - 275));
      const top = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 330));
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
      pop.innerHTML = `<div class="notion-popover-section">Insert Block <span class="muted" style="font-weight:400">(↑↓ Enter Esc)</span></div>`;

      slashState = { blockEl, items: filtered, activeIndex };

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
          if (!slashState || !popoverEl) return;
          slashState.activeIndex = idx;
          popoverEl.querySelectorAll('.notion-menu-item').forEach((b, i) => b.classList.toggle('active', i === idx));
        });
        btn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          applySlashItem(item.type);
        });
        pop.appendChild(btn);
      });

      document.body.appendChild(pop);
      popoverEl = pop;
    }

    function moveSlashSelection(delta) {
      if (!slashState || !popoverEl) return;
      const len = slashState.items.length;
      slashState.activeIndex = (slashState.activeIndex + delta + len) % len;
      const btns = popoverEl.querySelectorAll('.notion-menu-item');
      btns.forEach((b, i) => b.classList.toggle('active', i === slashState.activeIndex));
      btns[slashState.activeIndex]?.scrollIntoView({ block: 'nearest' });
    }

    function applySlashItem(targetType) {
      const targetBlock = slashState ? slashState.blockEl : null;
      closeSlashMenu();
      if (targetBlock && editorRoot.contains(targetBlock)) {
        targetBlock.innerHTML = '<br>';
        placeCaretAtStart(targetBlock);
        saveCurrentSelection();
      }
      insertOrConvertBlock(targetType, { clearText: true });
    }

    // ------------------------------------------------------------------------
    // Image Ingest Integration (Session-Scoped)
    // ------------------------------------------------------------------------

    function ingestImagesAtCaret(blobs) {
      const active = getActiveContext ? getActiveContext() : null;
      if (!active || !active.filename) return;
      const format = (storage.getSettings().notesImageFormat || 'webp').toLowerCase();

      const sel = window.getSelection();
      const activeRange = (sel && sel.rangeCount > 0 && editorRoot.contains(sel.getRangeAt(0).startContainer))
        ? sel.getRangeAt(0)
        : (savedRange && editorRoot.contains(savedRange.startContainer) ? savedRange : null);
      const startNode = activeRange ? activeRange.startContainer : null;
      const anchorLi = startNode
        ? (startNode.nodeType === 1 ? startNode.closest('li') : startNode.parentElement?.closest('li'))
        : null;
      let anchorTop = startNode ? getTopLevelBlock(startNode) : null;

      // If caret is inside a list (e.g. between items of a Numbered List <ol>),
      // split the top-level list right at the active item so the image inserts in-between
      // and subsequent <ol> items preserve continuous numbering via <ol start="N">.
      let listSplitDone = false;
      const splitListIfNeeded = () => {
        if (listSplitDone || !anchorLi || !anchorTop || !editorRoot.contains(anchorTop)) return;
        const topTag = anchorTop.tagName.toLowerCase();
        if (topTag !== 'ol' && topTag !== 'ul') return;
        listSplitDone = true;

        // Climb to the direct child <li> of anchorTop
        let topLi = anchorLi;
        while (topLi && topLi.parentElement && topLi.parentElement !== anchorTop) {
          topLi = topLi.parentElement.closest('li');
        }
        if (!topLi || topLi.parentElement !== anchorTop) return;

        const allDirectLis = Array.from(anchorTop.children).filter((el) => el.tagName && el.tagName.toLowerCase() === 'li');
        const liIndex = allDirectLis.indexOf(topLi);
        if (liIndex < 0) return;

        const isChecklist = topTag === 'ul' && anchorTop.classList.contains('note-checklist');
        const currentStart = topTag === 'ol' ? Math.max(1, parseInt(anchorTop.getAttribute('start') || '1', 10) || 1) : 1;
        const followingLis = allDirectLis.slice(liIndex + 1);

        // Check whether the active <li> itself is empty (no text and no nested list)
        const liClone = topLi.cloneNode(true);
        liClone.querySelectorAll('.note-check-box').forEach((el) => el.remove());
        const liIsEmpty = !liClone.querySelector('ul, ol') && (liClone.textContent || '').trim() === '';

        let keptBeforeCount = liIndex + 1;
        if (liIsEmpty) {
          topLi.remove();
          keptBeforeCount = liIndex;
        }

        if (followingLis.length > 0) {
          const contList = document.createElement(topTag);
          if (isChecklist) contList.className = 'note-checklist';
          if (topTag === 'ol') {
            const nextStart = currentStart + keptBeforeCount;
            if (nextStart > 1) contList.setAttribute('start', String(nextStart));
          }
          followingLis.forEach((li) => contList.appendChild(li));
          anchorTop.insertAdjacentElement('afterend', contList);
        }

        if (anchorTop.children.length === 0) {
          const prevEl = anchorTop.previousElementSibling;
          anchorTop.remove();
          anchorTop = prevEl;
        }
      };

      Media.ingestImageBlobs(blobs, {
        targetFilename: active.filename,
        editSessionId: active.editSessionId,
        isSameSession: (fn, sid) => {
          const now = getActiveContext ? getActiveContext() : null;
          return Boolean(now && now.filename === fn && now.editSessionId === sid);
        },
        insertPlaceholder: () => {
          splitListIfNeeded();
          const fig = document.createElement('figure');
          fig.className = 'note-island note-image-island is-uploading';
          fig.setAttribute('contenteditable', 'false');
          fig.setAttribute('data-align', 'center');
          fig.innerHTML = `<div class="note-img-uploading-box">Saving screenshot...</div>`;

          const isEmptyP = anchorTop && anchorTop.tagName.toLowerCase() === 'p' && (anchorTop.textContent || '').trim() === '';
          if (isEmptyP) {
            anchorTop.replaceWith(fig);
          } else if (anchorTop && editorRoot.contains(anchorTop)) {
            anchorTop.insertAdjacentElement('afterend', fig);
          } else if (editorRoot.firstElementChild) {
            editorRoot.insertAdjacentElement('afterbegin', fig);
          } else {
            editorRoot.appendChild(fig);
          }
          anchorTop = fig;
          Islands.ensureIslandGuardians(editorRoot);
          return fig;
        },
        onHydrate: (placeholderEl, meta) => {
          if (!placeholderEl || !placeholderEl.isConnected) return;
          placeholderEl.classList.remove('is-uploading');
          placeholderEl.innerHTML = '';
          const img = document.createElement('img');
          img.setAttribute('data-asset-src', meta.relPath);
          img.setAttribute('alt', 'screenshot');
          img.setAttribute('draggable', 'false');
          img.setAttribute('decoding', 'async');
          if (meta.width > 0) img.setAttribute('data-w', String(meta.width));
          if (meta.height > 0) img.setAttribute('data-h', String(meta.height));
          placeholderEl.appendChild(img);
          viewportLoader.observe(img);
          Islands.ensureIslandGuardians(editorRoot);
          notifyDirty(true);
          kernel.toast(`Saved image to ${meta.relPath}`, 'success');
        },
        onSwitchNotice: (savedRelPath) => {
          kernel.toast(`Finished saving image to ${savedRelPath} (switched notes before insert)`, 'info', 5000);
        },
        onError: (err, placeholderEl) => {
          if (placeholderEl && placeholderEl.isConnected) {
            placeholderEl.classList.remove('is-uploading');
            placeholderEl.classList.add('is-upload-error');
            placeholderEl.innerHTML = `<div class="note-img-error-box"><span>Image save failed: ${Schema.escapeHtml(err.message)}</span><button type="button" class="btn btn-xs">Remove</button></div>`;
            placeholderEl.querySelector('button').addEventListener('click', () => {
              placeholderEl.remove();
              Islands.ensureIslandGuardians(editorRoot);
            });
          }
          kernel.toast(`Image paste failed: ${err.message}`, 'error', 4500);
        },
        onPendingDelta,
        storage,
        format
      });
    }

    // ------------------------------------------------------------------------
    // Paste & Drop Dispatch
    // ------------------------------------------------------------------------

    function insertHtmlBlocksAtSelection(htmlFragment) {
      const sel = window.getSelection();
      let range = (sel && sel.rangeCount > 0 && editorRoot.contains(sel.getRangeAt(0).commonAncestorContainer))
        ? sel.getRangeAt(0)
        : null;

      const tmp = document.createElement('div');
      tmp.innerHTML = htmlFragment;
      const nodes = Array.from(tmp.childNodes);
      if (nodes.length === 0) return;

      const currentTop = range ? getTopLevelBlock(range.startContainer) : editorRoot.lastElementChild;
      const isBlockInsert = nodes.some((n) => n.nodeType === 1 && /^(p|h[1-3]|ul|ol|blockquote|hr|div|figure)$/i.test(n.tagName));

      if (!isBlockInsert && range) {
        range.deleteContents();
        const frag = document.createDocumentFragment();
        let lastNode = null;
        for (const n of nodes) {
          lastNode = n;
          frag.appendChild(n);
        }
        range.insertNode(frag);
        if (lastNode) {
          const nextR = document.createRange();
          nextR.setStartAfter(lastNode);
          nextR.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextR);
        }
        return;
      }

      if (range && !range.collapsed) {
        range.deleteContents();
      }

      const isEmptyP = currentTop && currentTop.tagName.toLowerCase() === 'p' && (currentTop.textContent || '').trim() === '';
      let cursor = currentTop;
      let lastInserted = null;

      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const blockEl = n.nodeType === 1 ? n : (() => {
          const p = document.createElement('p');
          p.textContent = n.nodeValue || '';
          return p;
        })();

        if (i === 0 && isEmptyP && currentTop) {
          currentTop.replaceWith(blockEl);
        } else if (cursor && editorRoot.contains(cursor)) {
          cursor.insertAdjacentElement('afterend', blockEl);
        } else {
          editorRoot.appendChild(blockEl);
        }
        cursor = blockEl;
        lastInserted = blockEl;
      }

      rehydrateEditorRoot();
      if (lastInserted && !lastInserted.classList.contains('note-island') && lastInserted.tagName.toLowerCase() !== 'hr') {
        placeCaretAtEnd(lastInserted);
      }
    }

    function handlePaste(e) {
      // Let code-block textareas and table cells handle their own pastes
      if (e.target && e.target.closest && e.target.closest('.note-code-island, .note-table-island')) {
        return;
      }
      const cd = e.clipboardData;
      if (!cd) return;

      const html = cd.getData('text/html') || '';
      const plainText = cd.getData('text/plain') || '';
      const imageFiles = Array.from(cd.items || [])
        .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
        .map((it) => it.getAsFile())
        .filter(Boolean);

      const intent = Codec.classifyClipboardIntent({ html, plainText, imageFiles });
      e.preventDefault();
      closePopovers();

      if (intent.kind === 'excel-table') {
        insertOrConvertBlock('table', { rows: intent.rows });
        return;
      }

      if (intent.kind === 'images') {
        ingestImagesAtCaret(intent.files);
        return;
      }

      if (intent.kind === 'rich-html') {
        pushSnapshotNow();
        const sanitized = Schema.sanitizeHtml(intent.html);
        if (sanitized.warnings.length > 0) {
          kernel.toast(sanitized.warnings[0], 'warning', 4500);
        }
        const cleanedHtml = sanitized.html.replace(/<span data-pasted-data-img="\d+"><\/span>/g, '');
        if (cleanedHtml.trim()) {
          insertHtmlBlocksAtSelection(cleanedHtml);
          notifyDirty(true);
        }
        if (sanitized.dataImages.length > 0) {
          const blobs = sanitized.dataImages.map(Media.dataUrlToBlob).filter(Boolean);
          if (blobs.length > 0) ingestImagesAtCaret(blobs);
        }
        return;
      }

      // Plain text (Notepad / Terminal / VS Code)
      const norm = intent.text || '';
      if (!norm) return;
      pushSnapshotNow();

      const isSingleLine = !norm.includes('\n') || (norm.endsWith('\n') && !norm.slice(0, -1).includes('\n'));
      if (isSingleLine) {
        const single = norm.endsWith('\n') ? norm.slice(0, -1) : norm;
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && editorRoot.contains(sel.getRangeAt(0).commonAncestorContainer)) {
          const r = sel.getRangeAt(0);
          r.deleteContents();
          const tNode = document.createTextNode(single);
          r.insertNode(tNode);
          const nextR = document.createRange();
          nextR.setStartAfter(tNode);
          nextR.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextR);
          // Promote guardian if pasted into one
          const top = getTopLevelBlock(tNode);
          if (top && top.getAttribute('data-guardian') === 'true') {
            top.removeAttribute('data-guardian');
            top.classList.remove('note-guardian');
          }
        } else {
          insertHtmlBlocksAtSelection(`<p>${Schema.escapeHtml(single)}</p>`);
        }
        notifyDirty(true);
        return;
      }

      const parsedHtml = Codec.parsePastedPlainTextToHtml(norm);
      insertHtmlBlocksAtSelection(parsedHtml);
      notifyDirty(true);
    }

    // ------------------------------------------------------------------------
    // Input, Keydown, CJK IME & Live Markdown Shortcuts
    // ------------------------------------------------------------------------

    function handleInput(e) {
      if (isRestoringUndo) return;
      if (e && e.target && e.target.closest && e.target.closest('.note-code-island, .note-table-island')) {
        return;
      }

      // Promote guardian if user typed into it
      const sel = window.getSelection();
      const top = sel && sel.rangeCount > 0 ? getTopLevelBlock(sel.anchorNode) : null;
      if (top && top.getAttribute('data-guardian') === 'true' && (top.textContent || '').trim().length > 0) {
        top.removeAttribute('data-guardian');
        top.classList.remove('note-guardian');
      }

      notifyDirty(false);

      // Strictly gate '/' and live Markdown shortcuts against CJK IME composition
      if (isComposing || (e && e.isComposing)) return;
      if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return;

      const blockEl = getClosestEditableBlock(sel.anchorNode);
      if (!blockEl || blockEl.classList.contains('note-island')) return;

      const rawText = (blockEl.textContent || '').replace(/\u00A0/g, ' ');
      const tag = blockEl.tagName.toLowerCase();

      // Live Markdown shortcuts on plain paragraph (including browser-synthesized <div>)
      if (tag === 'p' || tag === 'div') {
        const shortcuts = [
          { re: /^#\s$/, type: 'h1' },
          { re: /^##\s$/, type: 'h2' },
          { re: /^###\s$/, type: 'h3' },
          { re: /^[-*]\s$/, type: 'ul' },
          { re: /^1\.\s$/, type: 'ol' },
          { re: /^\[\s?\]\s$/, type: 'checklist', checked: false },
          { re: /^\[[xX]\]\s$/, type: 'checklist', checked: true },
          { re: /^>\s$/, type: 'blockquote' }
        ];
        for (const rule of shortcuts) {
          if (rule.re.test(rawText)) {
            insertOrConvertBlock(rule.type, { clearText: true, checked: rule.checked });
            return;
          }
        }
        if (rawText === '---') {
          insertOrConvertBlock('hr', { clearText: true });
          return;
        }
      }

      // Slash menu trigger (only when line starts with '/')
      if (rawText.startsWith('/')) {
        const query = rawText.slice(1).split(/\s/)[0];
        if (rawText.includes(' ')) {
          closeSlashMenu();
        } else {
          openSlashMenu(blockEl, query);
        }
      } else if (slashState) {
        closeSlashMenu();
      }
    }

    function handleKeyDown(e) {
      if (e.target && e.target.closest && e.target.closest('.note-code-island, .note-table-island')) {
        return;
      }

      // Always gate IME composition (Cangjie, Quick, Bopomofo, Jyutping)
      if (isComposing || e.isComposing || e.keyCode === 229) {
        return;
      }

      // Slash menu navigation
      if (slashState && popoverEl) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveSlashSelection(1);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveSlashSelection(-1);
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const item = slashState.items[slashState.activeIndex];
          if (item) applySlashItem(item.type);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          closeSlashMenu();
          return;
        }
      }

      // Keyboard shortcuts: Ctrl/Cmd + Z/Y/B/I/U/E/S
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
        if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return; }
        if (k === 'b') { e.preventDefault(); toggleInlineFormat('strong'); return; }
        if (k === 'i') { e.preventDefault(); toggleInlineFormat('em'); return; }
        if (k === 'u') { e.preventDefault(); toggleInlineFormat('u'); return; }
        if (k === 'e') { e.preventDefault(); toggleInlineFormat('code'); return; }
        if (k === 's') { e.preventDefault(); if (onRequestSave) onRequestSave(); return; }
      }

      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);

      // Cross-island range deletion (atomic cleanup)
      if ((e.key === 'Backspace' || e.key === 'Delete') && !range.collapsed) {
        const startTop = getTopLevelBlock(range.startContainer);
        const endTop = getTopLevelBlock(range.endContainer);
        if (startTop && endTop && startTop !== endTop) {
          const children = Array.from(editorRoot.children);
          const sIdx = children.indexOf(startTop);
          const eIdx = children.indexOf(endTop);
          const spansIsland = children.slice(sIdx, eIdx + 1).some((c) => c.classList.contains('note-island') || c.tagName.toLowerCase() === 'hr');
          if (spansIsland) {
            e.preventDefault();
            pushSnapshotNow();
            range.deleteContents();
            for (const c of Array.from(editorRoot.children)) {
              if (c.nodeType === 1 && !c.classList.contains('note-island') && c.tagName.toLowerCase() !== 'hr' && !c.innerHTML.trim()) {
                c.remove();
              }
            }
            Islands.ensureIslandGuardians(editorRoot);
            notifyDirty(true);
            return;
          }
        }
      }

      // Robustly resolve active <li> even when caret is inside nested tags or on <ul>/<ol>
      const resolveLiFromNode = (node, offset = 0) => {
        if (!node) return null;
        if (node.nodeType === 3) {
          const found = node.parentElement ? node.parentElement.closest('li') : null;
          return found && editorRoot.contains(found) ? found : null;
        }
        if (node.nodeType === 1) {
          const direct = node.closest('li');
          if (direct && editorRoot.contains(direct)) return direct;
          const nt = node.tagName.toLowerCase();
          if ((nt === 'ul' || nt === 'ol') && editorRoot.contains(node)) {
            const child = node.children[Math.min(offset, Math.max(0, node.children.length - 1))];
            if (child && child.tagName.toLowerCase() === 'li') return child;
          }
        }
        return null;
      };

      const activeLi = resolveLiFromNode(range.startContainer, range.startOffset);
      const blockEl = activeLi || getClosestEditableBlock(range.startContainer);
      if (!blockEl) return;
      const tag = blockEl.tagName.toLowerCase();

      // Notion-style Tab (indent) / Shift+Tab (outdent) inside bulleted, numbered, and checklist items
      const measureLiTextOffset = (liEl, r) => {
        try {
          const pre = document.createRange();
          pre.selectNodeContents(liEl);
          const firstSub = Array.from(liEl.children).find((c) => {
            const t = c.tagName && c.tagName.toLowerCase();
            return t === 'ul' || t === 'ol';
          });
          if (firstSub) pre.setEndBefore(firstSub);
          pre.setEnd(r.startContainer, r.startOffset);
          return pre.toString().length;
        } catch (_) {
          return 0;
        }
      };

      const restoreLiTextOffset = (liEl, targetOffset) => {
        editorRoot.focus();
        let remaining = targetOffset;
        const walker = document.createTreeWalker(liEl, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            const parentLi = node.parentElement ? node.parentElement.closest('li') : null;
            if (parentLi !== liEl) return NodeFilter.FILTER_REJECT;
            if (node.parentElement && node.parentElement.classList.contains('note-check-box')) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
          }
        });
        let tn = walker.nextNode();
        let lastTn = null;
        while (tn) {
          lastTn = tn;
          const len = (tn.nodeValue || '').length;
          if (remaining <= len) {
            const nr = document.createRange();
            nr.setStart(tn, remaining);
            nr.collapse(true);
            const s = window.getSelection();
            s.removeAllRanges();
            s.addRange(nr);
            return;
          }
          remaining -= len;
          tn = walker.nextNode();
        }
        if (lastTn) {
          const nr = document.createRange();
          nr.setStart(lastTn, (lastTn.nodeValue || '').length);
          nr.collapse(true);
          const s = window.getSelection();
          s.removeAllRanges();
          s.addRange(nr);
        } else {
          placeCaretAtStart(liEl);
        }
      };

      const indentListItem = (liEl, { skipSnapshot = false, preserveCaret = true } = {}) => {
        const parentList = liEl.parentElement;
        if (!parentList) return false;
        const listTag = parentList.tagName.toLowerCase();
        const isChecklist = listTag === 'ul' && parentList.classList.contains('note-checklist');

        let prevLi = liEl.previousElementSibling;
        if (!prevLi || prevLi.tagName.toLowerCase() !== 'li') {
          // If user created two separate adjacent lists of the same kind, nest under the previous list's last <li>
          const prevList = parentList.previousElementSibling;
          if (
            prevList &&
            prevList.tagName.toLowerCase() === listTag &&
            (isChecklist ? prevList.classList.contains('note-checklist') : !prevList.classList.contains('note-checklist')) &&
            prevList.lastElementChild &&
            prevList.lastElementChild.tagName.toLowerCase() === 'li'
          ) {
            prevLi = prevList.lastElementChild;
          } else {
            return false;
          }
        }

        if (!skipSnapshot) pushSnapshotNow();
        const offset = preserveCaret ? measureLiTextOffset(liEl, range) : 0;

        let childList = Array.from(prevLi.children).reverse().find((c) => {
          const ct = c.tagName && c.tagName.toLowerCase();
          if (ct !== listTag) return false;
          return isChecklist ? c.classList.contains('note-checklist') : !c.classList.contains('note-checklist');
        });
        if (!childList) {
          childList = document.createElement(listTag);
          if (isChecklist) childList.className = 'note-checklist';
          prevLi.appendChild(childList);
        }
        childList.appendChild(liEl);
        if (parentList.children.length === 0) parentList.remove();
        if (isChecklist) Islands.hydrateChecklists(editorRoot, islandCallbacks);
        if (preserveCaret) restoreLiTextOffset(liEl, offset);
        notifyDirty(true);
        return true;
      };

      const outdentListItem = (liEl, { skipSnapshot = false, preserveCaret = true, convertRootToP = false } = {}) => {
        const parentList = liEl.parentElement;
        if (!parentList) return false;
        const grandLi = parentList.parentElement ? parentList.parentElement.closest('li') : null;
        if (!grandLi || !editorRoot.contains(grandLi)) {
          if (convertRootToP) {
            insertOrConvertBlock('p', { caretPosition: 'start' });
            return true;
          }
          return false;
        }

        if (!skipSnapshot) pushSnapshotNow();
        const offset = preserveCaret ? measureLiTextOffset(liEl, range) : 0;
        const listTag = parentList.tagName.toLowerCase();
        const isChecklist = listTag === 'ul' && parentList.classList.contains('note-checklist');

        // Keep any following siblings under the outdented item as nested children (Notion behavior)
        const following = [];
        let sib = liEl.nextElementSibling;
        while (sib) {
          const next = sib.nextElementSibling;
          if (sib.tagName && sib.tagName.toLowerCase() === 'li') following.push(sib);
          sib = next;
        }
        if (following.length > 0) {
          let sub = Array.from(liEl.children).reverse().find((c) => {
            const ct = c.tagName && c.tagName.toLowerCase();
            if (ct !== listTag) return false;
            return isChecklist ? c.classList.contains('note-checklist') : !c.classList.contains('note-checklist');
          });
          if (!sub) {
            sub = document.createElement(listTag);
            if (isChecklist) sub.className = 'note-checklist';
            liEl.appendChild(sub);
          }
          following.forEach((f) => sub.appendChild(f));
        }

        grandLi.insertAdjacentElement('afterend', liEl);
        if (parentList.children.length === 0) parentList.remove();
        if (isChecklist) Islands.hydrateChecklists(editorRoot, islandCallbacks);
        if (preserveCaret) restoreLiTextOffset(liEl, offset);
        notifyDirty(true);
        return true;
      };

      if (e.key === 'Tab') {
        if (activeLi) {
          e.preventDefault();
          // Collect all selected <li> elements if user highlighted multiple list rows
          const endLi = resolveLiFromNode(range.endContainer, range.endOffset);
          if (!range.collapsed && endLi && endLi !== activeLi) {
            const allLis = Array.from(editorRoot.querySelectorAll('li'));
            const sIdx = allLis.indexOf(activeLi);
            const eIdx = allLis.indexOf(endLi);
            if (sIdx >= 0 && eIdx >= sIdx) {
              pushSnapshotNow();
              const targets = allLis.slice(sIdx, eIdx + 1);
              if (e.shiftKey) {
                for (let i = targets.length - 1; i >= 0; i -= 1) {
                  outdentListItem(targets[i], { skipSnapshot: true, preserveCaret: false });
                }
              } else {
                for (const t of targets) {
                  indentListItem(t, { skipSnapshot: true, preserveCaret: false });
                }
              }
              placeCaretAtEnd(endLi);
              return;
            }
          }
          if (e.shiftKey) {
            outdentListItem(activeLi, { convertRootToP: true });
          } else {
            indentListItem(activeLi);
          }
          return;
        }
      }

      // ```lang + Enter -> Code Block Island
      if (e.key === 'Enter' && !e.shiftKey && (tag === 'p' || tag === 'div')) {
        const txt = (blockEl.textContent || '').trim();
        const fence = txt.match(/^```([a-zA-Z0-9_-]*)$/);
        if (fence) {
          e.preventDefault();
          insertOrConvertBlock('code', { lang: fence[1] || 'bash', clearText: true });
          return;
        }
      }

      // Enter in heading -> start new paragraph below (not another heading)
      if (e.key === 'Enter' && !e.shiftKey && (tag === 'h1' || tag === 'h2' || tag === 'h3')) {
        e.preventDefault();
        pushSnapshotNow();
        const afterRange = document.createRange();
        afterRange.setStart(range.endContainer, range.endOffset);
        afterRange.setEnd(blockEl, blockEl.childNodes.length);
        const tail = afterRange.extractContents();
        const p = document.createElement('p');
        if (tail.textContent.trim().length > 0) p.appendChild(tail);
        else p.innerHTML = '<br>';
        blockEl.insertAdjacentElement('afterend', p);
        placeCaretAtStart(p);
        notifyDirty(true);
        return;
      }

      // Enter inside empty <li> -> outdent if nested, or exit cleanly to <p> (avoiding Chromium <div>)
      if (e.key === 'Enter' && !e.shiftKey && tag === 'li') {
        const liClone = blockEl.cloneNode(true);
        liClone.querySelectorAll('.note-check-box, ul, ol').forEach((el) => el.remove());
        const ownText = (liClone.textContent || '').trim();
        const isNestedLi = Boolean(blockEl.parentElement && blockEl.parentElement.parentElement && blockEl.parentElement.parentElement.closest('li'));
        if (!ownText) {
          e.preventDefault();
          if (isNestedLi) {
            outdentListItem(blockEl);
          } else {
            insertOrConvertBlock('p', { clearText: true, caretPosition: 'start' });
          }
          return;
        }
      }

      // Enter inside checklist <li> -> exit if empty, else create new unchecked checklist <li>
      if (e.key === 'Enter' && !e.shiftKey && tag === 'li' && blockEl.parentElement && blockEl.parentElement.classList.contains('note-checklist')) {
        e.preventDefault();
        pushSnapshotNow();
        const liClone = blockEl.cloneNode(true);
        liClone.querySelectorAll('.note-check-box, ul, ol').forEach((el) => el.remove());
        const plainText = (liClone.textContent || '').trim();
        if (!plainText) {
          insertOrConvertBlock('p', { clearText: true, caretPosition: 'start' });
          return;
        }
        const nextLi = document.createElement('li');
        nextLi.setAttribute('data-checked', 'false');
        nextLi.innerHTML = '<br>';
        blockEl.insertAdjacentElement('afterend', nextLi);
        Islands.hydrateChecklists(editorRoot, islandCallbacks);
        placeCaretAtStart(nextLi);
        notifyDirty(true);
        return;
      }

      // Forward Delete at end of block directly before an island: select island cleanly
      if (e.key === 'Delete' && range.collapsed) {
        const post = document.createRange();
        post.selectNodeContents(blockEl);
        post.setStart(range.endContainer, range.endOffset);
        if (post.toString().length === 0) {
          const top = getTopLevelBlock(blockEl);
          const next = top ? top.nextElementSibling : null;
          if (next && next.classList.contains('note-island')) {
            e.preventDefault();
            if (next.classList.contains('note-image-island')) {
              imageController.selectFigure(next);
            } else if (next.classList.contains('note-code-island')) {
              next.classList.add('is-focused');
              const ta = next.querySelector('textarea');
              if (ta) ta.focus();
            } else if (next.classList.contains('note-table-island')) {
              const firstCell = next.querySelector('th, td');
              if (firstCell) firstCell.focus();
            }
            return;
          }
          if (next && next.tagName.toLowerCase() === 'hr') {
            e.preventDefault();
            pushSnapshotNow();
            next.remove();
            Islands.ensureIslandGuardians(editorRoot);
            notifyDirty(true);
            return;
          }
        }
      }

      // Backspace at start of block: outdent/convert list in-place keeping caret at column 0, or select preceding island
      if (e.key === 'Backspace' && range.collapsed) {
        const preLen = tag === 'li'
          ? measureLiTextOffset(blockEl, range)
          : (() => {
              const pre = document.createRange();
              pre.selectNodeContents(blockEl);
              pre.setEnd(range.startContainer, range.startOffset);
              return pre.toString().length;
            })();
        if (preLen === 0) {
          if (tag === 'li') {
            const isNestedLi = Boolean(blockEl.parentElement && blockEl.parentElement.parentElement && blockEl.parentElement.parentElement.closest('li'));
            e.preventDefault();
            if (isNestedLi) {
              outdentListItem(blockEl);
            } else {
              insertOrConvertBlock('p', { caretPosition: 'start' });
            }
            return;
          }
          if (tag === 'blockquote' || tag === 'h1' || tag === 'h2' || tag === 'h3') {
            e.preventDefault();
            insertOrConvertBlock('p', { caretPosition: 'start' });
            return;
          }
          const top = getTopLevelBlock(blockEl);
          const prev = top ? top.previousElementSibling : null;
          if (prev && prev.classList.contains('note-island')) {
            e.preventDefault();
            if (prev.classList.contains('note-image-island')) {
              imageController.selectFigure(prev);
            } else if (prev.classList.contains('note-code-island')) {
              prev.classList.add('is-focused');
              const ta = prev.querySelector('textarea');
              if (ta) ta.focus();
            } else if (prev.classList.contains('note-table-island')) {
              const cells = prev.querySelectorAll('th, td');
              if (cells.length) cells[cells.length - 1].focus();
            }
            return;
          }
          if (prev && prev.tagName.toLowerCase() === 'hr') {
            e.preventDefault();
            pushSnapshotNow();
            prev.remove();
            Islands.ensureIslandGuardians(editorRoot);
            notifyDirty(true);
          }
        }
      }
    }

    // ------------------------------------------------------------------------
    // Event Wiring & Teardown
    // ------------------------------------------------------------------------

    const onCompStart = () => { isComposing = true; };
    const onCompEnd = () => { isComposing = false; };
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      if (!editorRoot.contains(sel.anchorNode)) return;
      const top = getTopLevelBlock(sel.anchorNode);
      const selEl = ribbonEl.querySelector('[data-ribbon-block]');
      if (selEl && top) {
        const t = top.tagName.toLowerCase();
        if (['p', 'h1', 'h2', 'h3', 'blockquote'].includes(t)) {
          selEl.value = t;
        }
      }
    };
    const onDocMouseDown = (e) => {
      if (popoverEl && !popoverEl.contains(e.target)) closeSlashMenu();
      if (colorPickerEl && !colorPickerEl.contains(e.target) && !e.target.closest('[data-picker]')) {
        closeColorPicker();
      }
    };
    const onDragOver = (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
        editorRoot.classList.add('is-file-drop-target');
      }
    };
    const onDragLeave = () => {
      editorRoot.classList.remove('is-file-drop-target');
    };
    const onDrop = (e) => {
      editorRoot.classList.remove('is-file-drop-target');
      const files = Array.from(e.dataTransfer?.files || []).filter((f) => f && f.type.startsWith('image/'));
      if (files.length === 0) return;
      e.preventDefault();
      ingestImagesAtCaret(files);
    };

    buildRibbon();
    editorRoot.addEventListener('compositionstart', onCompStart);
    editorRoot.addEventListener('compositionend', onCompEnd);
    editorRoot.addEventListener('input', handleInput);
    editorRoot.addEventListener('keydown', handleKeyDown);
    editorRoot.addEventListener('paste', handlePaste);
    editorRoot.addEventListener('dragover', onDragOver);
    editorRoot.addEventListener('dragleave', onDragLeave);
    editorRoot.addEventListener('drop', onDrop);
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('mousedown', onDocMouseDown);

    // ------------------------------------------------------------------------
    // Public Controller API
    // ------------------------------------------------------------------------

    function loadDocument(pageTitle, canonicalHtml) {
      isRestoringUndo = true;
      try {
        imageController.deselectFigure();
        closePopovers();
        if (titleInput) titleInput.value = pageTitle || '';
        editorRoot.innerHTML = canonicalHtml || '<p><br></p>';
        rehydrateEditorRoot();
        resetUndoStack();
      } finally {
        isRestoringUndo = false;
      }
    }

    function getMarkdown() {
      return Codec.serializeDomToMarkdown(titleInput ? titleInput.value : '', editorRoot);
    }

    function getStats() {
      const blocks = Array.from(editorRoot.children).filter((c) => c.getAttribute('data-guardian') !== 'true').length;
      const text = `${titleInput ? titleInput.value : ''} ${editorRoot.innerText || editorRoot.textContent || ''}`.trim();
      const words = text ? text.split(/\s+/).length : 0;
      return { blocks, words };
    }

    function getActiveImageCount() {
      return viewportLoader.getActiveCount();
    }

    function destroy() {
      if (undoTimer) {
        clearTimeout(undoTimer);
        undoTimer = null;
      }
      closePopovers();
      imageController.destroy();
      viewportLoader.disconnect();
      editorRoot.removeEventListener('compositionstart', onCompStart);
      editorRoot.removeEventListener('compositionend', onCompEnd);
      editorRoot.removeEventListener('input', handleInput);
      editorRoot.removeEventListener('keydown', handleKeyDown);
      editorRoot.removeEventListener('paste', handlePaste);
      editorRoot.removeEventListener('dragover', onDragOver);
      editorRoot.removeEventListener('dragleave', onDragLeave);
      editorRoot.removeEventListener('drop', onDrop);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('mousedown', onDocMouseDown);
    }

    return {
      loadDocument,
      getMarkdown,
      getStats,
      getActiveImageCount,
      syncFormatToggle,
      insertOrConvertBlock,
      ingestImagesAtCaret,
      undo,
      redo,
      clearUndoHistory: resetUndoStack,
      closePopovers,
      destroy
    };
  }

  window.NotesEditor = Object.freeze({ create, SLASH_ITEMS });
})();
