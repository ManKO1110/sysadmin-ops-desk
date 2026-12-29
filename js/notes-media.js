(() => {
  'use strict';

  const CACHE_DB_NAME = 'opsdesk_notes_index';
  const CACHE_DB_VERSION = 1;
  const STORE_FTS = 'notes_fts';
  const STORE_HASHES = 'asset_hashes';

  const DEFAULT_MAX_ACTIVE_URLS = 28;
  const DEFAULT_CONCURRENCY = 4;
  const DEFAULT_WEBP_QUALITY = 0.85;
  const DEFAULT_MAX_EDGE = 2560;

  // --------------------------------------------------------------------------
  // Unified Cache DB (opsdesk_notes_index v1: notes_fts + asset_hashes)
  // Primary runtime store is in-memory Maps; IndexedDB is best-effort for file:// resilience.
  // --------------------------------------------------------------------------

  const memHashCache = new Map(); // key: `${wsId}::${sha256}` -> relPath
  const memFtsCache = new Map();  // key: `${wsId}::${path}` -> { workspaceId, path, title, lastModified, size, bodyLower, previewText }
  let idbUnavailable = false;

  function openNotesCacheDb() {
    return new Promise((resolve, reject) => {
      if (idbUnavailable || typeof indexedDB === 'undefined') {
        return reject(new Error('IndexedDB unavailable'));
      }
      try {
        const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_FTS)) {
            db.createObjectStore(STORE_FTS, { keyPath: 'key' });
          }
          if (!db.objectStoreNames.contains(STORE_HASHES)) {
            db.createObjectStore(STORE_HASHES, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          idbUnavailable = true;
          reject(req.error || new Error('IndexedDB open failed'));
        };
      } catch (err) {
        idbUnavailable = true;
        reject(err);
      }
    });
  }

  async function idbGet(storeName, key) {
    try {
      const db = await openNotesCacheDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => { db.close(); resolve(req.result || null); };
        req.onerror = () => { db.close(); resolve(null); };
      });
    } catch (_) {
      return null;
    }
  }

  async function idbPut(storeName, record) {
    try {
      const db = await openNotesCacheDb();
      await new Promise((resolve) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(record);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      });
    } catch (_) {}
  }

  async function idbDelete(storeName, key) {
    try {
      const db = await openNotesCacheDb();
      await new Promise((resolve) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      });
    } catch (_) {}
  }

  async function idbGetAllForWorkspace(storeName, workspaceId) {
    try {
      const db = await openNotesCacheDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => {
          db.close();
          const rows = Array.isArray(req.result) ? req.result : [];
          resolve(rows.filter((r) => r && r.workspaceId === workspaceId));
        };
        req.onerror = () => { db.close(); resolve([]); };
      });
    } catch (_) {
      return [];
    }
  }

  const CacheDb = Object.freeze({
    DB_NAME: CACHE_DB_NAME,
    DB_VERSION: CACHE_DB_VERSION,
    STORE_FTS,
    STORE_HASHES,
    memHashCache,
    memFtsCache,

    async getAssetPathByHash(workspaceId, sha256) {
      const key = `${workspaceId}::${sha256}`;
      if (memHashCache.has(key)) return memHashCache.get(key);
      const row = await idbGet(STORE_HASHES, key);
      if (row && row.path) {
        memHashCache.set(key, row.path);
        return row.path;
      }
      return null;
    },

    async setAssetPathByHash(workspaceId, sha256, relPath) {
      const key = `${workspaceId}::${sha256}`;
      memHashCache.set(key, relPath);
      await idbPut(STORE_HASHES, { key, workspaceId, sha256, path: relPath, updatedAt: Date.now() });
    },

    async deleteAssetHashByPath(workspaceId, relPath) {
      for (const [k, v] of Array.from(memHashCache.entries())) {
        if (k.startsWith(`${workspaceId}::`) && v === relPath) {
          memHashCache.delete(k);
          await idbDelete(STORE_HASHES, k);
        }
      }
    },

    async hydrateFtsWorkspace(workspaceId) {
      const rows = await idbGetAllForWorkspace(STORE_FTS, workspaceId);
      for (const r of rows) {
        if (r && r.key) memFtsCache.set(r.key, r);
      }
      return rows.length;
    },

    getFtsEntry(workspaceId, path) {
      return memFtsCache.get(`${workspaceId}::${path}`) || null;
    },

    async upsertFtsEntry(workspaceId, entry) {
      const key = `${workspaceId}::${entry.path}`;
      const record = { ...entry, key, workspaceId };
      memFtsCache.set(key, record);
      await idbPut(STORE_FTS, record);
    },

    async deleteFtsEntry(workspaceId, path) {
      const key = `${workspaceId}::${path}`;
      memFtsCache.delete(key);
      await idbDelete(STORE_FTS, key);
    },

    async deleteFtsFolder(workspaceId, folderPath) {
      const prefix = `${workspaceId}::${folderPath}/`;
      for (const key of Array.from(memFtsCache.keys())) {
        if (key.startsWith(prefix)) {
          memFtsCache.delete(key);
          await idbDelete(STORE_FTS, key);
        }
      }
    },

    listFtsForWorkspace(workspaceId) {
      const prefix = `${workspaceId}::`;
      const out = [];
      for (const [k, v] of memFtsCache.entries()) {
        if (k.startsWith(prefix)) out.push(v);
      }
      return out;
    }
  });

  // --------------------------------------------------------------------------
  // Compression (file:// baseline main-thread <canvas>; HTTP optional Worker)
  // --------------------------------------------------------------------------

  let httpWorker = null;
  let httpWorkerUrl = null;
  let httpWorkerFailed = false;
  let workerReqSeq = 1;
  const workerPending = new Map();

  function terminateWorker() {
    if (httpWorker) {
      try { httpWorker.terminate(); } catch (_) {}
      httpWorker = null;
    }
    if (httpWorkerUrl) {
      try { URL.revokeObjectURL(httpWorkerUrl); } catch (_) {}
      httpWorkerUrl = null;
    }
    for (const [, p] of workerPending.entries()) {
      p.reject(new Error('Worker terminated'));
    }
    workerPending.clear();
  }

  function canUseHttpWorker() {
    if (httpWorkerFailed) return false;
    if (typeof window === 'undefined' || !window.location) return false;
    const proto = String(window.location.protocol || '');
    if (proto !== 'http:' && proto !== 'https:') return false;
    return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined';
  }

  function ensureHttpWorker() {
    if (!canUseHttpWorker()) return null;
    if (httpWorker) return httpWorker;
    try {
      const workerCode = `
        self.onmessage = async (e) => {
          const { id, blob, quality, maxEdge } = e.data;
          try {
            const bmp = await createImageBitmap(blob);
            let w = bmp.width;
            let h = bmp.height;
            if (maxEdge && Math.max(w, h) > maxEdge) {
              const scale = maxEdge / Math.max(w, h);
              w = Math.max(1, Math.round(w * scale));
              h = Math.max(1, Math.round(h * scale));
            }
            const canvas = new OffscreenCanvas(w, h);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bmp, 0, 0, w, h);
            bmp.close();
            const outBlob = await canvas.convertToBlob({ type: 'image/webp', quality });
            self.postMessage({ id, ok: true, blob: outBlob, width: w, height: h });
          } catch (err) {
            self.postMessage({ id, ok: false, error: err && err.message ? err.message : 'Worker encode failed' });
          }
        };
      `;
      httpWorkerUrl = URL.createObjectURL(new Blob([workerCode], { type: 'application/javascript' }));
      httpWorker = new Worker(httpWorkerUrl);
      httpWorker.onmessage = (e) => {
        const { id, ok, blob, width, height, error } = e.data || {};
        const pending = workerPending.get(id);
        if (!pending) return;
        workerPending.delete(id);
        if (ok && blob) pending.resolve({ blob, width, height });
        else pending.reject(new Error(error || 'Worker encode error'));
      };
      httpWorker.onerror = () => {
        httpWorkerFailed = true;
        terminateWorker();
      };
      return httpWorker;
    } catch (_) {
      httpWorkerFailed = true;
      terminateWorker();
      return null;
    }
  }

  async function compressViaWorker(blob, quality, maxEdge) {
    const w = ensureHttpWorker();
    if (!w) throw new Error('Worker unavailable');
    const id = workerReqSeq++;
    return new Promise((resolve, reject) => {
      workerPending.set(id, { resolve, reject });
      try {
        w.postMessage({ id, blob, quality, maxEdge });
      } catch (err) {
        workerPending.delete(id);
        reject(err);
      }
    });
  }

  async function decodeImageDimensions(blob) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(blob);
        const dims = { width: bmp.width, height: bmp.height, bitmap: bmp };
        return dims;
      } catch (_) {}
    }
    if (typeof document !== 'undefined' && typeof Image !== 'undefined' && typeof URL !== 'undefined') {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(url);
          resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0, imageEl: img });
        };
        img.onerror = (err) => {
          URL.revokeObjectURL(url);
          reject(err);
        };
        img.src = url;
      });
    }
    return { width: 0, height: 0 };
  }

  async function compressViaMainThreadCanvas(blob, targetType, quality, maxEdge) {
    if (typeof document === 'undefined') {
      return { blob, width: 0, height: 0 };
    }
    const decoded = await decodeImageDimensions(blob);
    let w = decoded.width;
    let h = decoded.height;
    const srcDrawable = decoded.bitmap || decoded.imageEl;

    if (!srcDrawable || !w || !h) {
      return { blob, width: w || 0, height: h || 0 };
    }

    if (maxEdge && Math.max(w, h) > maxEdge) {
      const scale = maxEdge / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(srcDrawable, 0, 0, w, h);
    if (decoded.bitmap && typeof decoded.bitmap.close === 'function') {
      decoded.bitmap.close();
    }

    const encoded = await new Promise((resolve) => {
      canvas.toBlob((out) => resolve(out), targetType, quality);
    });

    if (encoded && encoded.type === targetType) {
      return { blob: encoded, width: w, height: h };
    }
    return { blob, width: decoded.width, height: decoded.height };
  }

  async function assertNotSvgBlob(blob) {
    const mime = String(blob?.type || '').toLowerCase();
    let head = '';
    try {
      if (typeof blob.slice === 'function' && typeof blob.slice(0, 512).text === 'function') {
        head = await blob.slice(0, 512).text();
      } else if (typeof blob.arrayBuffer === 'function') {
        const buf = await blob.arrayBuffer();
        head = new TextDecoder().decode(new Uint8Array(buf).slice(0, 512));
      }
    } catch (_) {}
    if (window.NotesSchema && window.NotesSchema.isSvgBlobOrText(mime, head)) {
      throw new Error('SVG images are blocked for security reasons.');
    }
  }

  async function compressImageBlob(blob, {
    format = 'webp',
    quality = DEFAULT_WEBP_QUALITY,
    maxEdge = DEFAULT_MAX_EDGE
  } = {}) {
    await assertNotSvgBlob(blob);

    // Keep animated GIFs unmodified; preserve lossless PNG when user toggled PNG mode
    const mime = String(blob.type || '').toLowerCase();
    if (format === 'png' || mime === 'image/gif') {
      try {
        const d = await decodeImageDimensions(blob);
        if (d.bitmap && typeof d.bitmap.close === 'function') d.bitmap.close();
        return { blob, width: d.width || 0, height: d.height || 0 };
      } catch (_) {
        return { blob, width: 0, height: 0 };
      }
    }

    // Try HTTP-only OffscreenCanvas Worker first; baseline for file:// is main-thread <canvas>
    if (canUseHttpWorker()) {
      try {
        const res = await compressViaWorker(blob, quality, maxEdge);
        if (res && res.blob && res.blob.type === 'image/webp') {
          return res;
        }
      } catch (_) {}
    }

    try {
      return await compressViaMainThreadCanvas(blob, 'image/webp', quality, maxEdge);
    } catch (_) {
      return { blob, width: 0, height: 0 };
    }
  }

  async function transcodeBlobToPng(blob) {
    const mime = String(blob?.type || '').toLowerCase();
    if (mime === 'image/png') return blob;
    const res = await compressViaMainThreadCanvas(blob, 'image/png', 1.0, 0);
    return res.blob;
  }

  async function computeSha256Hex(blob) {
    if (typeof crypto === 'undefined' || !crypto.subtle || typeof blob.arrayBuffer !== 'function') {
      return null;
    }
    try {
      const buf = await blob.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    } catch (_) {
      return null;
    }
  }

  function dataUrlToBlob(dataUrl) {
    const match = String(dataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
    if (!match) return null;
    const mime = match[1].toLowerCase();
    if (mime.includes('svg')) return null;
    const bin = atob(match[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  // --------------------------------------------------------------------------
  // Deterministic Session-Scoped Multi-Image Ingest
  // --------------------------------------------------------------------------

  async function ingestImageBlobs(blobs, {
    targetFilename,
    editSessionId,
    isSameSession,
    insertPlaceholder,
    onHydrate,
    onSwitchNotice,
    onError,
    onPendingDelta,
    storage,
    format = 'webp'
  }) {
    const list = Array.isArray(blobs) ? blobs.filter(Boolean) : [];
    if (list.length === 0) return [];

    // 1. Insert immediate placeholders (<50 ms)
    const placeholders = list.map((b, idx) =>
      insertPlaceholder ? insertPlaceholder(b, idx) : null
    );

    const savedPaths = [];
    const wsId = storage.getWorkspaceId ? storage.getWorkspaceId() : (storage.getWorkspaceName() || 'default');

    for (let i = 0; i < list.length; i += 1) {
      const rawBlob = list[i];
      const placeholderEl = placeholders[i];
      if (onPendingDelta) onPendingDelta(1);
      try {
        const compressed = await compressImageBlob(rawBlob, { format });
        const sha = await computeSha256Hex(compressed.blob);
        let relPath = null;

        if (sha) {
          const cached = await CacheDb.getAssetPathByHash(wsId, sha);
          if (cached && await storage.assetExists(cached)) {
            relPath = cached;
          }
        }

        if (!relPath) {
          relPath = await storage.saveAsset(compressed.blob, { shardByMonth: true });
          if (sha) {
            await CacheDb.setAssetPathByHash(wsId, sha, relPath);
          }
        }

        savedPaths.push(relPath);

        if (typeof isSameSession === 'function' && isSameSession(targetFilename, editSessionId)) {
          if (onHydrate) {
            onHydrate(placeholderEl, {
              relPath,
              width: compressed.width,
              height: compressed.height
            });
          }
        } else if (onSwitchNotice) {
          onSwitchNotice(relPath, targetFilename);
        }
      } catch (err) {
        if (onError) onError(err, placeholderEl);
      } finally {
        if (onPendingDelta) onPendingDelta(-1);
      }
    }

    return savedPaths;
  }

  // --------------------------------------------------------------------------
  // Ref-Counted Viewport Windowing (IntersectionObserver + 28-Image LRU)
  // --------------------------------------------------------------------------

  function createViewportLoader({
    scrollEl,
    storage,
    maxActive = DEFAULT_MAX_ACTIVE_URLS,
    concurrency = DEFAULT_CONCURRENCY
  }) {
    const activeMap = new Map(); // Map<HTMLImageElement, relPath> (LRU order)
    const visibleSet = new Set();
    const pendingQueue = [];
    const queuedSet = new Set();
    let inFlight = 0;
    let destroyed = false;

    const evictIfNeeded = () => {
      if (activeMap.size <= maxActive) return;
      for (const [imgEl, relPath] of Array.from(activeMap.entries())) {
        if (activeMap.size <= maxActive) break;
        if (visibleSet.has(imgEl)) continue;
        imgEl.removeAttribute('src');
        imgEl.classList.remove('is-loaded');
        activeMap.delete(imgEl);
        storage.releaseAssetUrl(relPath);
      }
    };

    const pumpQueue = () => {
      if (destroyed) return;
      while (inFlight < concurrency && pendingQueue.length > 0) {
        const imgEl = pendingQueue.shift();
        queuedSet.delete(imgEl);
        if (!imgEl || !imgEl.isConnected || activeMap.has(imgEl)) continue;
        const relPath = imgEl.getAttribute('data-asset-src');
        if (!relPath) continue;

        inFlight += 1;
        storage.acquireAssetUrl(relPath)
          .then((url) => {
            if (destroyed || !imgEl.isConnected) {
              if (url) storage.releaseAssetUrl(relPath);
              return;
            }
            if (!url) {
              imgEl.alt = `Missing local asset: ${relPath}`;
              return;
            }
            imgEl.onload = () => {
              imgEl.classList.add('is-loaded');
              // Backfill natural aspect ratio in memory for legacy v1.0.8 images without marking _dirty
              if (!imgEl.getAttribute('data-w') && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
                const fig = imgEl.closest('figure');
                if (fig) {
                  fig.style.setProperty('--img-aspect', `${imgEl.naturalWidth} / ${imgEl.naturalHeight}`);
                }
              }
            };
            imgEl.src = url;
            activeMap.set(imgEl, relPath);
            evictIfNeeded();
          })
          .catch(() => {})
          .finally(() => {
            inFlight = Math.max(0, inFlight - 1);
            pumpQueue();
          });
      }
    };

    const applyInitialAspect = (imgEl) => {
      const dw = parseInt(imgEl.getAttribute('data-w') || '', 10);
      const dh = parseInt(imgEl.getAttribute('data-h') || '', 10);
      const fig = imgEl.closest('figure');
      if (fig && dw > 0 && dh > 0) {
        fig.style.setProperty('--img-aspect', `${dw} / ${dh}`);
      }
    };

    const observer = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
        if (destroyed) return;
        for (const entry of entries) {
          const imgEl = entry.target;
          if (entry.isIntersecting) {
            visibleSet.add(imgEl);
            if (activeMap.has(imgEl)) {
              // Refresh LRU recency
              const path = activeMap.get(imgEl);
              activeMap.delete(imgEl);
              activeMap.set(imgEl, path);
            } else if (!queuedSet.has(imgEl)) {
              queuedSet.add(imgEl);
              pendingQueue.push(imgEl);
            }
          } else {
            visibleSet.delete(imgEl);
          }
        }
        pumpQueue();
      }, { root: scrollEl || null, rootMargin: '500px 0px' })
      : null;

    const observe = (imgEl) => {
      if (destroyed || !imgEl) return;
      applyInitialAspect(imgEl);
      if (observer) {
        observer.observe(imgEl);
      } else if (!activeMap.has(imgEl) && !queuedSet.has(imgEl)) {
        visibleSet.add(imgEl);
        queuedSet.add(imgEl);
        pendingQueue.push(imgEl);
        pumpQueue();
      }
    };

    const observeAll = (rootEl) => {
      if (destroyed || !rootEl) return;
      // Release entries for detached images
      for (const [imgEl, relPath] of Array.from(activeMap.entries())) {
        if (!imgEl.isConnected) {
          activeMap.delete(imgEl);
          visibleSet.delete(imgEl);
          storage.releaseAssetUrl(relPath);
        }
      }
      rootEl.querySelectorAll('img[data-asset-src]').forEach(observe);
    };

    const getActiveCount = () => activeMap.size;

    const disconnect = () => {
      destroyed = true;
      if (observer) observer.disconnect();
      pendingQueue.length = 0;
      queuedSet.clear();
      visibleSet.clear();
      for (const [imgEl, relPath] of Array.from(activeMap.entries())) {
        imgEl.removeAttribute('src');
        storage.releaseAssetUrl(relPath);
      }
      activeMap.clear();
    };

    return { observe, observeAll, getActiveCount, disconnect };
  }

  // --------------------------------------------------------------------------
  // Image Selection, Drag-Resize, Floating Action Bar, Copy Image & Lightbox
  // --------------------------------------------------------------------------

  function attachImageController({ editorRoot, storage, kernel, onMutate, onRemoveFigure }) {
    let selectedFigure = null;
    let lightboxEl = null;
    let lightboxUrl = null;
    let lightboxRelPath = null;
    let lightboxMouseDownOnBackdrop = false;

    const closeLightbox = () => {
      if (lightboxEl) {
        lightboxEl.remove();
        lightboxEl = null;
      }
      if (lightboxRelPath) {
        storage.releaseAssetUrl(lightboxRelPath);
        lightboxRelPath = null;
        lightboxUrl = null;
      }
      document.removeEventListener('keydown', onLightboxEsc, true);
    };

    const onLightboxEsc = (e) => {
      if (e.key === 'Escape' && lightboxEl) {
        e.preventDefault();
        e.stopPropagation();
        closeLightbox();
      }
    };

    const triggerBlobDownload = (blob, filename) => {
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(dlUrl), 1500);
    };

    const copyAssetImageToClipboard = async (relPath) => {
      const rawBlob = await storage.readAssetBlob(relPath);
      if (!rawBlob) {
        kernel.toast('Could not read local image file', 'error');
        return;
      }
      const pngBlob = await transcodeBlobToPng(rawBlob);
      const baseName = relPath.split('/').pop().replace(/\.[^.]+$/, '') + '.png';
      try {
        if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
          kernel.toast('Image copied to clipboard (PNG)', 'success');
          return;
        }
      } catch (_) {}
      // file:// or restricted-clipboard fallback: download PNG cleanly
      triggerBlobDownload(pngBlob, baseName);
      kernel.toast('Clipboard image write restricted here — downloaded PNG instead', 'info', 4000);
    };

    const openLightbox = async (figure) => {
      closeLightbox();
      const img = figure.querySelector('img[data-asset-src]');
      if (!img) return;
      const relPath = img.getAttribute('data-asset-src');
      const alt = img.getAttribute('alt') || 'image';
      const url = await storage.acquireAssetUrl(relPath);
      if (!url) {
        kernel.toast(`Could not load ${relPath}`, 'error');
        return;
      }
      lightboxUrl = url;
      lightboxRelPath = relPath;

      const overlay = document.createElement('div');
      overlay.className = 'note-lightbox-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.innerHTML = `
        <div class="note-lightbox-bar">
          <div class="note-lightbox-meta">
            <span class="note-lightbox-caption">${window.NotesSchema.escapeHtml(alt)}</span>
            <span class="mono muted" style="font-size:11.5px">${window.NotesSchema.escapeHtml(relPath)}</span>
          </div>
          <div class="note-lightbox-actions">
            <button type="button" class="btn btn-xs" data-lb-zoom>100% / Fit</button>
            <button type="button" class="btn btn-xs" data-lb-copy>Copy PNG</button>
            <button type="button" class="btn btn-xs" data-lb-download>Download</button>
            <button type="button" class="btn btn-xs btn-danger" data-lb-close>&times; Close (Esc)</button>
          </div>
        </div>
        <div class="note-lightbox-stage">
          <img class="note-lightbox-img" src="${url}" alt="${window.NotesSchema.escapeHtml(alt)}" draggable="false">
        </div>
      `;

      const stage = overlay.querySelector('.note-lightbox-stage');
      const lbImg = overlay.querySelector('.note-lightbox-img');

      overlay.querySelector('[data-lb-zoom]').addEventListener('click', () => {
        lbImg.classList.toggle('is-actual-size');
      });
      lbImg.addEventListener('click', (e) => {
        e.stopPropagation();
        lbImg.classList.toggle('is-actual-size');
      });
      overlay.querySelector('[data-lb-copy]').addEventListener('click', () => copyAssetImageToClipboard(relPath));
      overlay.querySelector('[data-lb-download]').addEventListener('click', async () => {
        const blob = await storage.readAssetBlob(relPath);
        if (blob) triggerBlobDownload(blob, relPath.split('/').pop());
      });
      overlay.querySelector('[data-lb-close]').addEventListener('click', closeLightbox);

      // Read-only Lightbox backdrop close (with mousedown-on-backdrop guard)
      stage.addEventListener('mousedown', (e) => {
        lightboxMouseDownOnBackdrop = (e.target === stage);
      });
      stage.addEventListener('click', (e) => {
        if (e.target === stage && lightboxMouseDownOnBackdrop) {
          closeLightbox();
        }
        lightboxMouseDownOnBackdrop = false;
      });

      document.body.appendChild(overlay);
      lightboxEl = overlay;
      document.addEventListener('keydown', onLightboxEsc, true);
    };

    const deselectFigure = () => {
      if (!selectedFigure) return;
      selectedFigure.classList.remove('is-selected');
      selectedFigure.querySelectorAll('.note-image-toolbar, .note-image-resize-handle').forEach((el) => el.remove());
      selectedFigure = null;
    };

    const syncCaptionEl = (figure) => {
      const img = figure.querySelector('img');
      if (!img) return;
      const alt = (img.getAttribute('alt') || '').trim();
      let cap = figure.querySelector('figcaption');
      if (alt && alt.toLowerCase() !== 'image' && alt.toLowerCase() !== 'screenshot') {
        if (!cap) {
          cap = document.createElement('figcaption');
          cap.className = 'note-image-figcaption';
          figure.appendChild(cap);
        }
        cap.textContent = alt;
      } else if (cap) {
        cap.remove();
      }
    };

    const selectFigure = (figure) => {
      if (selectedFigure === figure) return;
      deselectFigure();
      if (!figure || figure.classList.contains('is-uploading')) return;
      selectedFigure = figure;
      figure.classList.add('is-selected');
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) sel.removeAllRanges();
        if (document.activeElement === editorRoot) editorRoot.blur();
      } catch (_) {}

      const img = figure.querySelector('img[data-asset-src]');
      if (!img) return;
      const relPath = img.getAttribute('data-asset-src');

      // Corner drag-resize handle (clamped 120px .. editor content width)
      const handle = document.createElement('div');
      handle.className = 'note-image-resize-handle';
      handle.title = 'Drag to resize width';
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        handle.setPointerCapture(e.pointerId);
        const startX = e.clientX;
        const startWidth = img.getBoundingClientRect().width || 400;
        const maxWidth = Math.max(240, editorRoot.clientWidth - 24);

        const onMove = (ev) => {
          const nextW = Math.round(Math.max(120, Math.min(maxWidth, startWidth + (ev.clientX - startX))));
          img.setAttribute('width', String(nextW));
        };
        const onUp = (ev) => {
          try { handle.releasePointerCapture(ev.pointerId); } catch (_) {}
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          if (onMutate) onMutate(true);
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      });

      // Compact floating action bar
      const bar = document.createElement('div');
      bar.className = 'note-image-toolbar';
      bar.innerHTML = `
        <button type="button" class="btn btn-xs" data-img-pct="25" title="25% width">25%</button>
        <button type="button" class="btn btn-xs" data-img-pct="50" title="50% width">50%</button>
        <button type="button" class="btn btn-xs" data-img-pct="75" title="75% width">75%</button>
        <button type="button" class="btn btn-xs" data-img-pct="100" title="Full width">100%</button>
        <span class="note-img-sep"></span>
        <button type="button" class="btn btn-xs" data-img-align="left" title="Align Left">L</button>
        <button type="button" class="btn btn-xs" data-img-align="center" title="Align Center">C</button>
        <button type="button" class="btn btn-xs" data-img-align="right" title="Align Right">R</button>
        <span class="note-img-sep"></span>
        <button type="button" class="btn btn-xs" data-img-caption title="Edit Caption">Caption</button>
        <button type="button" class="btn btn-xs" data-img-copy title="Copy PNG to Clipboard">Copy</button>
        <button type="button" class="btn btn-xs" data-img-zoom title="Zoom Lightbox">Zoom</button>
        <button type="button" class="btn btn-xs btn-danger" data-img-remove title="Remove image block">&times;</button>
      `;

      bar.addEventListener('mousedown', (e) => e.stopPropagation());
      bar.addEventListener('click', (e) => {
        e.stopPropagation();
        const pctBtn = e.target.closest('[data-img-pct]');
        if (pctBtn) {
          const pct = Number(pctBtn.dataset.imgPct);
          const maxW = Math.max(240, editorRoot.clientWidth - 24);
          if (pct >= 100) {
            img.removeAttribute('width');
          } else {
            img.setAttribute('width', String(Math.round((maxW * pct) / 100)));
          }
          if (onMutate) onMutate(true);
          return;
        }
        const alignBtn = e.target.closest('[data-img-align]');
        if (alignBtn) {
          figure.setAttribute('data-align', alignBtn.dataset.imgAlign);
          if (onMutate) onMutate(true);
          return;
        }
        if (e.target.closest('[data-img-caption]')) {
          const current = img.getAttribute('alt') || '';
          const next = prompt('Image caption (saved as alt text):', current === 'image' || current === 'screenshot' ? '' : current);
          if (next !== null) {
            img.setAttribute('alt', next.trim() || 'image');
            syncCaptionEl(figure);
            if (onMutate) onMutate(true);
          }
          return;
        }
        if (e.target.closest('[data-img-copy]')) {
          copyAssetImageToClipboard(relPath);
          return;
        }
        if (e.target.closest('[data-img-zoom]')) {
          openLightbox(figure);
          return;
        }
        if (e.target.closest('[data-img-remove]')) {
          const target = figure;
          deselectFigure();
          if (onRemoveFigure) onRemoveFigure(target);
          else {
            target.remove();
            if (onMutate) onMutate(true);
          }
        }
      });

      figure.appendChild(handle);
      figure.appendChild(bar);
    };

    const onClick = (e) => {
      const fig = e.target.closest('figure.note-image-island');
      if (fig && editorRoot.contains(fig)) {
        e.stopPropagation();
        selectFigure(fig);
      } else if (selectedFigure && !e.target.closest('.note-image-toolbar')) {
        deselectFigure();
      }
    };

    const onDblClick = (e) => {
      const fig = e.target.closest('figure.note-image-island');
      if (fig && editorRoot.contains(fig) && !e.target.closest('.note-image-toolbar')) {
        e.preventDefault();
        e.stopPropagation();
        openLightbox(fig);
      }
    };

    const onDocClick = (e) => {
      if (selectedFigure && !selectedFigure.contains(e.target)) {
        deselectFigure();
      }
    };

    const onDocKeyDown = (e) => {
      if (!selectedFigure || lightboxEl) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const active = document.activeElement;
        if (
          active &&
          active !== editorRoot &&
          (
            active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.tagName === 'SELECT' ||
            (active.classList && active.classList.contains('note-table-cell'))
          )
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const target = selectedFigure;
        deselectFigure();
        if (onRemoveFigure) onRemoveFigure(target);
      } else if (e.key === 'Escape') {
        deselectFigure();
      }
    };

    editorRoot.addEventListener('click', onClick);
    editorRoot.addEventListener('dblclick', onDblClick);
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onDocKeyDown, true);

    const hydrateCaptions = (root) => {
      (root || editorRoot).querySelectorAll('figure.note-image-island').forEach(syncCaptionEl);
    };

    const destroy = () => {
      deselectFigure();
      closeLightbox();
      editorRoot.removeEventListener('click', onClick);
      editorRoot.removeEventListener('dblclick', onDblClick);
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onDocKeyDown, true);
    };

    return { selectFigure, deselectFigure, getSelectedFigure: () => selectedFigure, openLightbox, hydrateCaptions, destroy };
  }

  window.NotesMedia = Object.freeze({
    CacheDb,
    compressImageBlob,
    transcodeBlobToPng,
    computeSha256Hex,
    dataUrlToBlob,
    ingestImageBlobs,
    createViewportLoader,
    attachImageController,
    terminateWorker
  });
})();
