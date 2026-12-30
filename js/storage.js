(() => {
  'use strict';

  const SCHEMA_VERSION = '1.0.0';
  const IDB_NAME = 'sysadmin-ops-desk-handles';
  const IDB_STORE = 'workspaceHandles';
  const IDB_KEY = 'lastWorkspace';
  const SAVE_DEBOUNCE_MS = 400;
  const VAULT_ITERATIONS = 310000;
  const VAULT_VERIFIER_PLAIN = 'sysadmin-ops-desk-vault-v1';
  const VAULT_IDLE_LOCK_MS = 15 * 60 * 1000;

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(String(b64 || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  /**
   * LocalStorageService encapsulates all File System Access API operations,
   * debounced data.json persistence, Markdown note CRUD, binary asset writing,
   * and ObjectURL lifecycle management.
   */
  class LocalStorageService {
    constructor(bus, kernel) {
      this.bus = bus;
      this.kernel = kernel;

      this.rootHandle = null;
      this.notesHandle = null;
      this.snippetsHandle = null;
      this.assetsHandle = null;
      this.dataFileHandle = null;

      this._data = this._createDefaultData();
      this._saveTimer = null;
      this._writeChain = Promise.resolve();
      this._activeWrites = 0;
      this._assetWriteChain = Promise.resolve();
      this._activeAssetWrites = 0;
      this._notesTreeCache = null;
      this._assetUrlCache = new Map(); // Map<relPath, { url, refCount }>

      this._vaultKey = null;
      this._vaultSecrets = null;
      this._vaultIdleTimer = null;
    }

    isSupported() {
      return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
    }

    isConnected() {
      return Boolean(this.rootHandle && this.notesHandle && this.snippetsHandle && this.assetsHandle && this.dataFileHandle);
    }

    getWorkspaceName() {
      return this.rootHandle ? this.rootHandle.name : null;
    }

    getWorkspaceId() {
      return this._data?.meta?.workspaceId || this.getWorkspaceName() || 'default';
    }

    _generateWorkspaceId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return crypto.randomUUID();
        }
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
          const b = new Uint8Array(16);
          crypto.getRandomValues(b);
          return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
        }
      } catch (_) {}
      return `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    }

    _createDefaultData() {
      const now = new Date().toISOString();
      return {
        meta: {
          schemaVersion: SCHEMA_VERSION,
          appVersion: this.kernel ? this.kernel.version : '1.2.0',
          workspaceId: this._generateWorkspaceId(),
          createdAt: now,
          updatedAt: now,
          revision: 1
        },
        settings: {
          expiryWarningDays: 30,
          defaultSshUser: 'root',
          defaultSshPort: 22,
          environments: ['Prod', 'UAT', 'Dev', 'Infra'],
          notesImageFormat: 'webp'
        },
        tasks: [],
        inventory: [],
        accounts: [],
        timeoff: [],
        calendar: {
          showHkHolidays: true,
          showInventoryExpiry: true,
          importedEvents: []
        },
        passwordHistory: [],
        vault: {
          enabled: false
        }
      };
    }

    _normalizeData(raw) {
      const defaults = this._createDefaultData();
      const parsed = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      const rawTasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
      const rawInventory = Array.isArray(parsed.inventory) ? parsed.inventory : [];
      const rawAccounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
      const rawTimeoff = Array.isArray(parsed.timeoff) ? parsed.timeoff : [];
      const rawEnvs = Array.isArray(parsed.settings?.environments) && parsed.settings.environments.length
        ? parsed.settings.environments
        : defaults.settings.environments;

      const normalizedTasks = rawTasks
        .filter((t) => t && typeof t === 'object' && !Array.isArray(t))
        .map((t) => this._normalizeTask(t));

      const normalizedInventory = rawInventory
        .filter((h) => h && typeof h === 'object' && !Array.isArray(h))
        .map((h) => this._normalizeHost(h, parsed.settings));

      const normalizedAccounts = rawAccounts
        .filter((a) => a && typeof a === 'object' && !Array.isArray(a))
        .map((a) => this._normalizeAccount(a));

      const normalizedTimeoff = rawTimeoff
        .filter((r) => r && typeof r === 'object' && !Array.isArray(r))
        .map((r) => this._normalizeTimeoff(r));

      const rawCal = parsed.calendar && typeof parsed.calendar === 'object' && !Array.isArray(parsed.calendar)
        ? parsed.calendar
        : {};
      const normalizedCalendar = {
        ...rawCal,
        showHkHolidays: rawCal.showHkHolidays !== false,
        showInventoryExpiry: rawCal.showInventoryExpiry !== false,
        importedEvents: Array.isArray(rawCal.importedEvents)
          ? rawCal.importedEvents
            .filter((ev) => ev && typeof ev === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(String(ev.date || '')))
            .map((ev) => ({
              ...ev,
              id: String(ev.id || '').trim() || (this.kernel ? this.kernel.uid('cal') : `cal_${Date.now().toString(36)}`),
              date: String(ev.date).slice(0, 10),
              title: String(ev.title || 'Holiday').trim() || 'Holiday',
              source: String(ev.source || 'ics').trim() || 'ics'
            }))
          : []
      };

      const envSet = [];
      const seen = new Set();
      const pushEnv = (name) => {
        const clean = String(name || '').trim();
        if (!clean) return;
        const key = clean.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          envSet.push(clean);
        }
      };
      rawEnvs.forEach(pushEnv);
      normalizedInventory.forEach((h) => pushEnv(h.environment));
      if (envSet.length === 0) defaults.settings.environments.forEach(pushEnv);

      const rawMeta = parsed.meta && typeof parsed.meta === 'object' && !Array.isArray(parsed.meta) ? parsed.meta : {};
      const existingWsId = typeof rawMeta.workspaceId === 'string' && rawMeta.workspaceId.trim()
        ? rawMeta.workspaceId.trim()
        : defaults.meta.workspaceId;
      const rawImgFmt = String(parsed.settings?.notesImageFormat || '').trim().toLowerCase();
      const notesImageFormat = rawImgFmt === 'png' ? 'png' : 'webp';

      return {
        // Preserve unknown future top-level keys for forward/backward version safety
        ...parsed,
        meta: {
          ...defaults.meta,
          ...rawMeta,
          workspaceId: existingWsId,
          schemaVersion: SCHEMA_VERSION,
          appVersion: this.kernel ? this.kernel.version : '1.2.0'
        },
        settings: {
          ...defaults.settings,
          ...(parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings) ? parsed.settings : {}),
          expiryWarningDays: Number(parsed.settings?.expiryWarningDays) > 0
            ? Number(parsed.settings.expiryWarningDays)
            : defaults.settings.expiryWarningDays,
          defaultSshPort: this._normalizePort(parsed.settings?.defaultSshPort, defaults.settings.defaultSshPort),
          defaultSshUser: String(parsed.settings?.defaultSshUser || defaults.settings.defaultSshUser).trim() || 'root',
          environments: envSet,
          notesImageFormat
        },
        tasks: normalizedTasks,
        inventory: normalizedInventory,
        accounts: normalizedAccounts,
        timeoff: normalizedTimeoff,
        calendar: normalizedCalendar,
        passwordHistory: Array.isArray(parsed.passwordHistory)
          ? parsed.passwordHistory
            .filter((p) => p && typeof p === 'object' && typeof p.value === 'string' && p.value.length > 0)
            .slice(0, 20)
            .map((p) => ({
              id: String(p.id || '').trim() || (this.kernel ? this.kernel.uid('pwd') : `pwd_${Date.now().toString(36)}`),
              value: p.value,
              length: Number(p.length) || p.value.length,
              entropyBits: Number(p.entropyBits) || 0,
              createdAt: p.createdAt || new Date().toISOString()
            }))
          : [],
        vault: parsed.vault && typeof parsed.vault === 'object' && parsed.vault.enabled
          ? { ...parsed.vault, enabled: true }
          : { enabled: false }
      };
    }

    _normalizePort(portVal, fallback = 22) {
      const n = Number(portVal);
      if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
      return fallback;
    }

    _normalizeTask(raw) {
      const now = new Date().toISOString();
      const statusRaw = String(raw.status || 'todo').trim().toLowerCase();
      let status = 'todo';
      if (statusRaw === 'in-progress' || statusRaw === 'in_progress' || statusRaw === 'inprogress' || statusRaw === 'doing') {
        status = 'in-progress';
      } else if (statusRaw === 'done' || statusRaw === 'complete' || statusRaw === 'completed') {
        status = 'done';
      }
      const prioRaw = String(raw.priority || 'P3').trim().toUpperCase();
      const priority = ['P1', 'P2', 'P3', 'P4'].includes(prioRaw) ? prioRaw : 'P3';

      return {
        ...raw,
        id: String(raw.id || '').trim() || (this.kernel ? this.kernel.uid('tsk') : `tsk_${Date.now().toString(36)}`),
        title: String(raw.title ?? 'Untitled Task'),
        description: String(raw.description ?? ''),
        status,
        priority,
        hostname: String(raw.hostname ?? ''),
        dueDate: String(raw.dueDate ?? ''),
        createdAt: raw.createdAt || now,
        updatedAt: raw.updatedAt || now
      };
    }

    _normalizeTimeoff(raw) {
      const now = new Date().toISOString();
      const typeRaw = String(raw.type || 'earn').trim().toLowerCase();
      const type = typeRaw === 'spend' ? 'spend' : 'earn';
      const round2 = (n) => Math.round(n * 100) / 100;
      const rawHours = Number.isFinite(Number(raw.rawHours)) && Number(raw.rawHours) >= 0 ? round2(Number(raw.rawHours)) : 0;
      const mealHours = Number.isFinite(Number(raw.mealHours)) && Number(raw.mealHours) >= 0 ? round2(Number(raw.mealHours)) : 0;
      const computedNet = Math.max(0, round2(rawHours - mealHours));
      const netHours = Number.isFinite(Number(raw.netHours)) && Number(raw.netHours) >= 0 ? round2(Number(raw.netHours)) : computedNet;
      return {
        ...raw,
        id: String(raw.id || '').trim() || (this.kernel ? this.kernel.uid('to') : `to_${Date.now().toString(36)}`),
        date: String(raw.date || now.slice(0, 10)).slice(0, 10),
        type,
        startTime: String(raw.startTime || '').trim(),
        endTime: String(raw.endTime || '').trim(),
        rawHours,
        mealHours,
        netHours,
        notes: String(raw.notes ?? ''),
        createdAt: raw.createdAt || now,
        updatedAt: raw.updatedAt || now
      };
    }

    _normalizeAccount(raw) {
      const now = new Date().toISOString();
      const safe = { ...raw };
      delete safe.password; // Never allow plaintext account password in data.json
      return {
        ...safe,
        id: String(raw.id || '').trim() || (this.kernel ? this.kernel.uid('acc') : `acc_${Date.now().toString(36)}`),
        service: String(raw.service ?? 'Untitled Account').trim() || 'Untitled Account',
        username: String(raw.username ?? '').trim(),
        url: String(raw.url ?? '').trim(),
        tags: this._normalizeTags(raw.tags),
        hasPassword: Boolean(raw.hasPassword),
        notes: String(raw.notes ?? ''),
        createdAt: raw.createdAt || now,
        updatedAt: raw.updatedAt || now
      };
    }

    _normalizeHost(raw, settingsObj = null) {
      const now = new Date().toISOString();
      const defaultPort = this._normalizePort(settingsObj?.defaultSshPort, 22);
      const defaultUser = String(settingsObj?.defaultSshUser || 'root').trim() || 'root';
      return {
        ...raw,
        id: String(raw.id || '').trim() || (this.kernel ? this.kernel.uid('srv') : `srv_${Date.now().toString(36)}`),
        hostname: String(raw.hostname ?? 'unnamed-host'),
        ip: String(raw.ip ?? ''),
        sshUser: String(raw.sshUser || defaultUser).trim() || defaultUser,
        sshPort: this._normalizePort(raw.sshPort, defaultPort),
        osModel: String(raw.osModel ?? ''),
        environment: String(raw.environment || 'Prod').trim() || 'Prod',
        tags: this._normalizeTags(raw.tags),
        expiryDate: String(raw.expiryDate ?? ''),
        notes: String(raw.notes ?? ''),
        createdAt: raw.createdAt || now,
        updatedAt: raw.updatedAt || now
      };
    }

    _normalizeTags(tagsInput) {
      const list = Array.isArray(tagsInput)
        ? tagsInput
        : String(tagsInput || '').split(',');
      const result = [];
      const seen = new Set();
      for (const item of list) {
        const clean = String(item || '').trim().replace(/^#/, '');
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          result.push(clean);
        }
      }
      return result;
    }

    /**
     * Prompt the user via File System Access API to mount a local directory.
     */
    async connectWorkspace() {
      if (!this.isSupported()) {
        throw new Error('File System Access API (showDirectoryPicker) is not supported in this browser.');
      }
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      await this._mountHandle(handle);
      await this._rememberHandle(handle);
      return this.getWorkspaceName();
    }

    /**
     * Re-authorize the last mounted directory handle stored in IndexedDB.
     */
    async reconnectLastWorkspace() {
      if (!this.isSupported()) {
        throw new Error('File System Access API is not supported in this browser.');
      }
      const handle = await this._loadRememberedHandle();
      if (!handle) {
        throw new Error('No previously mounted workspace found. Please select a folder.');
      }
      const opts = { mode: 'readwrite' };
      let perm = await handle.queryPermission(opts);
      if (perm !== 'granted') {
        perm = await handle.requestPermission(opts);
      }
      if (perm !== 'granted') {
        throw new Error('Write permission to the workspace folder was denied.');
      }
      await this._mountHandle(handle);
      return this.getWorkspaceName();
    }

    /**
     * Request readwrite permission on the currently mounted rootHandle in place
     * without remounting or emitting workspace:connected (preserves unsaved editor state).
     */
    async requestWritePermission() {
      if (!this.rootHandle) {
        throw new Error('No mounted workspace to re-authorize.');
      }
      const opts = { mode: 'readwrite' };
      if (typeof this.rootHandle.queryPermission === 'function') {
        const current = await this.rootHandle.queryPermission(opts);
        if (current === 'granted') return true;
      }
      if (typeof this.rootHandle.requestPermission !== 'function') {
        return true;
      }
      const next = await this.rootHandle.requestPermission(opts);
      return next === 'granted';
    }

    async getRememberedWorkspaceName() {
      const handle = await this._loadRememberedHandle();
      return handle ? handle.name : null;
    }

    /**
     * Mount a directory handle and initialize data.json, notes/, and assets/.
     */
    async _mountHandle(dirHandle) {
      this.revokeAssetUrls();
      this._notesTreeCache = null;
      this.lockVault('switch');
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }

      this.rootHandle = dirHandle;
      this.notesHandle = await dirHandle.getDirectoryHandle('notes', { create: true });
      this.snippetsHandle = await dirHandle.getDirectoryHandle('snippets', { create: true });
      this.assetsHandle = await dirHandle.getDirectoryHandle('assets', { create: true });
      this.dataFileHandle = await dirHandle.getFileHandle('data.json', { create: true });

      const file = await this.dataFileHandle.getFile();
      const text = (await file.text()).trim();

      if (!text) {
        this._data = this._createDefaultData();
        await this._writeDataFile();
      } else {
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch (err) {
          // Non-destructive recovery: back up corrupt file and reinitialize defaults so workspace still opens
          const backupName = `data.json.corrupt_${Date.now()}.bak`;
          try {
            const bakHandle = await dirHandle.getFileHandle(backupName, { create: true });
            const bakWritable = await bakHandle.createWritable();
            await bakWritable.write(text);
            await bakWritable.close();
          } catch (_) {}
          this._data = this._createDefaultData();
          await this._writeDataFile();
          if (this.kernel && typeof this.kernel.toast === 'function') {
            this.kernel.toast(
              `data.json was corrupted; backed up to ${backupName} and reinitialized safely.`,
              'warning',
              6000
            );
          }
        }
        if (parsed !== null) {
          this._data = this._normalizeData(parsed);
        }
      }

      this.bus.emit('workspace:connected', {
        name: this.rootHandle.name,
        handle: this.rootHandle,
        data: this.getData()
      });
    }

    // ------------------------------------------------------------------------
    // Structured Data (data.json) Read/Write & Debounced Persistence
    // ------------------------------------------------------------------------

    getData() {
      return this._data;
    }

    getMeta() {
      return this._data.meta;
    }

    getSettings() {
      return this._data.settings;
    }

    updateSettings(partial) {
      this._data.settings = { ...this._data.settings, ...partial };
      this.scheduleSave('settings');
      this.bus.emit('data:changed', { scope: 'settings' });
    }

    getTasks() {
      return this._data.tasks;
    }

    saveTask(task) {
      const now = new Date().toISOString();
      const idx = this._data.tasks.findIndex((t) => t.id === task.id);
      if (idx >= 0) {
        this._data.tasks[idx] = {
          ...this._data.tasks[idx],
          ...task,
          updatedAt: now
        };
      } else {
        this._data.tasks.unshift({
          id: task.id || this.kernel.uid('tsk'),
          title: task.title || 'Untitled Task',
          description: task.description || '',
          status: task.status || 'todo',
          priority: task.priority || 'P3',
          hostname: task.hostname || '',
          dueDate: task.dueDate || '',
          createdAt: now,
          updatedAt: now
        });
      }
      this.scheduleSave('tasks');
      this.bus.emit('tasks:updated', this._data.tasks);
      this.bus.emit('data:changed', { scope: 'tasks' });
    }

    deleteTask(taskId) {
      this._data.tasks = this._data.tasks.filter((t) => t.id !== taskId);
      this.scheduleSave('tasks');
      this.bus.emit('tasks:updated', this._data.tasks);
      this.bus.emit('data:changed', { scope: 'tasks' });
    }

    getInventory() {
      return this._data.inventory;
    }

    getEnvironments() {
      const envs = this._data.settings.environments;
      return Array.isArray(envs) && envs.length ? envs : ['Prod', 'UAT', 'Dev', 'Infra'];
    }

    addEnvironment(envName) {
      const clean = String(envName || '').trim();
      if (!clean) throw new Error('Environment name cannot be empty.');
      const current = this.getEnvironments();
      const existing = current.find((e) => e.toLowerCase() === clean.toLowerCase());
      if (existing) return existing;
      this._data.settings.environments = [...current, clean];
      this.scheduleSave('settings');
      this.bus.emit('inventory:updated', this._data.inventory);
      this.bus.emit('data:changed', { scope: 'settings' });
      return clean;
    }

    saveHost(host) {
      const now = new Date().toISOString();
      const envName = String(host.environment || 'Prod').trim() || 'Prod';
      const currentEnvs = this.getEnvironments();
      if (!currentEnvs.some((e) => e.toLowerCase() === envName.toLowerCase())) {
        this._data.settings.environments = [...currentEnvs, envName];
      }
      // Never persist plaintext password on the host object in data.json
      const safeInput = { ...host };
      delete safeInput.password;

      const normalized = {
        ...safeInput,
        sshPort: Number(safeInput.sshPort) || this._data.settings.defaultSshPort || 22,
        sshUser: (safeInput.sshUser || this._data.settings.defaultSshUser || 'root').trim(),
        environment: envName,
        tags: this._normalizeTags(safeInput.tags)
      };
      const idx = this._data.inventory.findIndex((h) => h.id === normalized.id);
      let savedRecord;
      if (idx >= 0) {
        savedRecord = {
          ...this._data.inventory[idx],
          ...normalized,
          updatedAt: now
        };
        this._data.inventory[idx] = savedRecord;
      } else {
        savedRecord = {
          id: normalized.id || this.kernel.uid('srv'),
          hostname: normalized.hostname || 'unnamed-host',
          ip: normalized.ip || '',
          sshUser: normalized.sshUser,
          sshPort: normalized.sshPort,
          osModel: normalized.osModel || '',
          environment: normalized.environment,
          tags: normalized.tags,
          hasPassword: Boolean(normalized.hasPassword),
          expiryDate: normalized.expiryDate || '',
          notes: normalized.notes || '',
          createdAt: now,
          updatedAt: now
        };
        this._data.inventory.unshift(savedRecord);
      }
      this.scheduleSave('inventory');
      this.bus.emit('inventory:updated', this._data.inventory);
      this.bus.emit('data:changed', { scope: 'inventory' });
      return savedRecord;
    }

    deleteHost(hostId) {
      this._data.inventory = this._data.inventory.filter((h) => h.id !== hostId);
      if (this.isVaultUnlocked() && this._vaultSecrets.hostPasswords[hostId]) {
        delete this._vaultSecrets.hostPasswords[hostId];
        this._persistVaultSecrets().catch((err) => {
          console.error('[LocalStorageService] Failed cleaning host password:', err);
        });
      }
      this.scheduleSave('inventory');
      this.bus.emit('inventory:updated', this._data.inventory);
      this.bus.emit('data:changed', { scope: 'inventory' });
    }

    getTimeoffRecords() {
      return Array.isArray(this._data.timeoff) ? this._data.timeoff : [];
    }

    saveTimeoffRecord(record) {
      if (!Array.isArray(this._data.timeoff)) this._data.timeoff = [];
      const now = new Date().toISOString();
      const normalized = this._normalizeTimeoff(record || {});
      const idx = this._data.timeoff.findIndex((r) => r.id === normalized.id);
      let saved;
      if (idx >= 0) {
        saved = {
          ...this._data.timeoff[idx],
          ...normalized,
          updatedAt: now
        };
        this._data.timeoff[idx] = saved;
      } else {
        saved = {
          ...normalized,
          id: record && record.id ? normalized.id : (this.kernel ? this.kernel.uid('to') : `to_${Date.now().toString(36)}`),
          createdAt: now,
          updatedAt: now
        };
        this._data.timeoff.unshift(saved);
      }
      this.scheduleSave('timeoff');
      this.bus.emit('timeoff:updated', this._data.timeoff);
      this.bus.emit('data:changed', { scope: 'timeoff' });
      return saved;
    }

    deleteTimeoffRecord(recordId) {
      if (!Array.isArray(this._data.timeoff)) this._data.timeoff = [];
      this._data.timeoff = this._data.timeoff.filter((r) => r.id !== recordId);
      this.scheduleSave('timeoff');
      this.bus.emit('timeoff:updated', this._data.timeoff);
      this.bus.emit('data:changed', { scope: 'timeoff' });
    }

    // ------------------------------------------------------------------------
    // Account Management CRUD (metadata in data.json; passwords in Vault)
    // ------------------------------------------------------------------------

    getAccounts() {
      return Array.isArray(this._data.accounts) ? this._data.accounts : [];
    }

    saveAccount(account) {
      if (!Array.isArray(this._data.accounts)) this._data.accounts = [];
      const now = new Date().toISOString();
      const safeInput = { ...(account || {}) };
      delete safeInput.password; // Strictly never write plaintext password into data.json
      const normalized = this._normalizeAccount(safeInput);
      const idx = this._data.accounts.findIndex((a) => a.id === normalized.id);
      let saved;
      if (idx >= 0) {
        saved = {
          ...this._data.accounts[idx],
          ...normalized,
          updatedAt: now
        };
        this._data.accounts[idx] = saved;
      } else {
        saved = {
          ...normalized,
          id: account && account.id ? normalized.id : (this.kernel ? this.kernel.uid('acc') : `acc_${Date.now().toString(36)}`),
          createdAt: now,
          updatedAt: now
        };
        this._data.accounts.unshift(saved);
      }
      this.scheduleSave('accounts');
      this.bus.emit('accounts:updated', this._data.accounts);
      this.bus.emit('data:changed', { scope: 'accounts' });
      return saved;
    }

    deleteAccount(accountId) {
      if (!Array.isArray(this._data.accounts)) this._data.accounts = [];
      this._data.accounts = this._data.accounts.filter((a) => a.id !== accountId);
      if (this.isVaultUnlocked() && this._vaultSecrets.accountPasswords && this._vaultSecrets.accountPasswords[accountId]) {
        delete this._vaultSecrets.accountPasswords[accountId];
        this._persistVaultSecrets().catch((err) => {
          console.error('[LocalStorageService] Failed cleaning account password:', err);
        });
      }
      this.scheduleSave('accounts');
      this.bus.emit('accounts:updated', this._data.accounts);
      this.bus.emit('data:changed', { scope: 'accounts' });
    }

    // ------------------------------------------------------------------------
    // Calendar Preferences & Imported iCalendar (.ics) Events
    // ------------------------------------------------------------------------

    getCalendarData() {
      if (!this._data.calendar || typeof this._data.calendar !== 'object') {
        this._data.calendar = { showHkHolidays: true, showInventoryExpiry: true, importedEvents: [] };
      }
      return this._data.calendar;
    }

    updateCalendarSettings(patch = {}) {
      const cal = this.getCalendarData();
      if (typeof patch.showHkHolidays === 'boolean') cal.showHkHolidays = patch.showHkHolidays;
      if (typeof patch.showInventoryExpiry === 'boolean') cal.showInventoryExpiry = patch.showInventoryExpiry;
      this.scheduleSave('calendar');
      this.bus.emit('calendar:updated', cal);
      this.bus.emit('data:changed', { scope: 'calendar' });
      return cal;
    }

    saveImportedCalendarEvents(events, { replaceSource = null } = {}) {
      const cal = this.getCalendarData();
      const existing = Array.isArray(cal.importedEvents) ? cal.importedEvents : [];
      const base = replaceSource
        ? existing.filter((ev) => ev.source !== replaceSource)
        : existing.slice();
      const dedup = new Map();
      for (const ev of base) {
        dedup.set(`${ev.date}|${ev.title}|${ev.source}`, ev);
      }
      let added = 0;
      for (const raw of (Array.isArray(events) ? events : [])) {
        const date = String(raw?.date || '').slice(0, 10);
        const title = String(raw?.title || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !title) continue;
        const source = String(raw.source || replaceSource || 'ics').trim() || 'ics';
        const key = `${date}|${title}|${source}`;
        if (!dedup.has(key)) {
          added += 1;
          dedup.set(key, {
            id: this.kernel ? this.kernel.uid('cal') : `cal_${Date.now().toString(36)}_${added}`,
            date,
            title,
            source
          });
        }
      }
      cal.importedEvents = Array.from(dedup.values()).sort((a, b) => a.date.localeCompare(b.date));
      this.scheduleSave('calendar');
      this.bus.emit('calendar:updated', cal);
      this.bus.emit('data:changed', { scope: 'calendar' });
      return { added, total: cal.importedEvents.length };
    }

    clearImportedCalendarEvents() {
      const cal = this.getCalendarData();
      cal.importedEvents = [];
      this.scheduleSave('calendar');
      this.bus.emit('calendar:updated', cal);
      this.bus.emit('data:changed', { scope: 'calendar' });
    }

    // ------------------------------------------------------------------------
    // Encrypted Secrets Vault (Web Crypto PBKDF2-SHA256 + AES-GCM-256)
    // Protects host passwords, account passwords, and passwordHistory at rest.
    // ------------------------------------------------------------------------

    isVaultSupported() {
      return typeof crypto !== 'undefined' && Boolean(crypto.subtle) && Boolean(crypto.getRandomValues);
    }

    isVaultEnabled() {
      return Boolean(this._data && this._data.vault && this._data.vault.enabled);
    }

    isVaultUnlocked() {
      return Boolean(this._vaultKey && this._vaultSecrets);
    }

    _touchVaultIdleTimer() {
      if (this._vaultIdleTimer) {
        clearTimeout(this._vaultIdleTimer);
        this._vaultIdleTimer = null;
      }
      if (this.isVaultUnlocked()) {
        this._vaultIdleTimer = setTimeout(() => {
          this.lockVault('idle');
          if (this.kernel && typeof this.kernel.toast === 'function') {
            this.kernel.toast('Vault auto-locked after 15 minutes of inactivity', 'info', 4000);
          }
        }, VAULT_IDLE_LOCK_MS);
      }
    }

    async _deriveVaultKey(masterPassword, saltBytes, iterations = VAULT_ITERATIONS) {
      if (!this.isVaultSupported()) {
        throw new Error('Web Crypto API (crypto.subtle) is unavailable in this browser context.');
      }
      const enc = new TextEncoder();
      const baseKey = await crypto.subtle.importKey(
        'raw',
        enc.encode(String(masterPassword)),
        { name: 'PBKDF2' },
        false,
        ['deriveKey']
      );
      return crypto.subtle.deriveKey(
        {
          name: 'PBKDF2',
          salt: saltBytes,
          iterations,
          hash: 'SHA-256'
        },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
    }

    async _aesEncryptString(key, plaintext) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const enc = new TextEncoder();
      const ctBuf = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        key,
        enc.encode(String(plaintext))
      );
      return {
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(ctBuf))
      };
    }

    async _aesDecryptString(key, payload) {
      const iv = base64ToBytes(payload.iv);
      const ct = base64ToBytes(payload.ct);
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        ct
      );
      return new TextDecoder().decode(plainBuf);
    }

    async _persistVaultSecrets() {
      if (!this.isVaultUnlocked() || !this.isVaultEnabled()) return;
      this._data.vault.secrets = await this._aesEncryptString(
        this._vaultKey,
        JSON.stringify(this._vaultSecrets)
      );
      await this.flushSave('vault');
    }

    async setupVault(masterPassword) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      if (!this.isVaultSupported()) {
        throw new Error('Web Crypto API is unavailable; cannot encrypt vault safely.');
      }
      const pwd = String(masterPassword || '');
      if (pwd.length < 6) {
        throw new Error('Master password must be at least 6 characters.');
      }
      if (this.isVaultEnabled()) {
        throw new Error('Vault is already enabled for this workspace.');
      }

      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await this._deriveVaultKey(pwd, salt, VAULT_ITERATIONS);
      const verifier = await this._aesEncryptString(key, VAULT_VERIFIER_PLAIN);

      // Migrate any existing plaintext passwordHistory into the encrypted vault
      const existingHistory = Array.isArray(this._data.passwordHistory) ? this._data.passwordHistory.slice(0, 20) : [];
      const secretsObj = {
        hostPasswords: {},
        accountPasswords: {},
        passwordHistory: existingHistory
      };
      const encryptedSecrets = await this._aesEncryptString(key, JSON.stringify(secretsObj));

      this._data.passwordHistory = [];
      this._data.vault = {
        enabled: true,
        kdf: 'PBKDF2-SHA256',
        iterations: VAULT_ITERATIONS,
        salt: bytesToBase64(salt),
        verifier,
        secrets: encryptedSecrets
      };

      this._vaultKey = key;
      this._vaultSecrets = secretsObj;
      this._touchVaultIdleTimer();

      await this.flushSave('vault-setup');
      this.bus.emit('vault:unlocked', { enabled: true });
      this.bus.emit('utilities:passwords-updated', this._vaultSecrets.passwordHistory);
      this.bus.emit('inventory:updated', this._data.inventory);
      this.bus.emit('accounts:updated', this._data.accounts);
    }

    async unlockVault(masterPassword) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      if (!this.isVaultEnabled()) throw new Error('Vault is not enabled for this workspace.');
      if (!this.isVaultSupported()) {
        throw new Error('Web Crypto API is unavailable in this browser context.');
      }

      const vault = this._data.vault;
      const salt = base64ToBytes(vault.salt);
      const iterations = Number(vault.iterations) || VAULT_ITERATIONS;
      const key = await this._deriveVaultKey(String(masterPassword || ''), salt, iterations);

      try {
        const check = await this._aesDecryptString(key, vault.verifier);
        if (check !== VAULT_VERIFIER_PLAIN) {
          throw new Error('Incorrect master password.');
        }
      } catch (_) {
        throw new Error('Incorrect master password.');
      }

      let decryptedSecrets = { hostPasswords: {}, accountPasswords: {}, passwordHistory: [] };
      if (vault.secrets && vault.secrets.iv && vault.secrets.ct) {
        try {
          const jsonStr = await this._aesDecryptString(key, vault.secrets);
          const parsed = JSON.parse(jsonStr);
          decryptedSecrets = {
            hostPasswords: parsed && typeof parsed.hostPasswords === 'object' && parsed.hostPasswords ? parsed.hostPasswords : {},
            accountPasswords: parsed && typeof parsed.accountPasswords === 'object' && parsed.accountPasswords ? parsed.accountPasswords : {},
            passwordHistory: Array.isArray(parsed?.passwordHistory) ? parsed.passwordHistory.slice(0, 20) : []
          };
        } catch (err) {
          throw new Error(`Vault secrets decryption failed: ${err.message}`);
        }
      }

      this._vaultKey = key;
      this._vaultSecrets = decryptedSecrets;
      this._touchVaultIdleTimer();
      this.bus.emit('vault:unlocked', { enabled: true });
      this.bus.emit('utilities:passwords-updated', this._vaultSecrets.passwordHistory);
      this.bus.emit('inventory:updated', this._data.inventory);
      this.bus.emit('accounts:updated', this._data.accounts);
    }

    lockVault(reason = 'manual') {
      const wasUnlocked = this.isVaultUnlocked();
      if (this._vaultIdleTimer) {
        clearTimeout(this._vaultIdleTimer);
        this._vaultIdleTimer = null;
      }
      this._vaultKey = null;
      this._vaultSecrets = null;
      if (wasUnlocked) {
        this.bus.emit('vault:locked', { reason });
        this.bus.emit('utilities:passwords-updated', []);
        this.bus.emit('inventory:updated', this._data.inventory);
        this.bus.emit('accounts:updated', this._data.accounts);
      }
    }

    async changeVaultPassword(currentPassword, newPassword) {
      if (!this.isVaultEnabled()) throw new Error('Vault is not enabled.');
      const nextPwd = String(newPassword || '');
      if (nextPwd.length < 6) throw new Error('New master password must be at least 6 characters.');

      await this.unlockVault(currentPassword);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const newKey = await this._deriveVaultKey(nextPwd, salt, VAULT_ITERATIONS);
      const verifier = await this._aesEncryptString(newKey, VAULT_VERIFIER_PLAIN);
      const encryptedSecrets = await this._aesEncryptString(newKey, JSON.stringify(this._vaultSecrets));

      this._data.vault = {
        enabled: true,
        kdf: 'PBKDF2-SHA256',
        iterations: VAULT_ITERATIONS,
        salt: bytesToBase64(salt),
        verifier,
        secrets: encryptedSecrets
      };
      this._vaultKey = newKey;
      this._touchVaultIdleTimer();
      await this.flushSave('vault-rekey');
      this.bus.emit('vault:unlocked', { enabled: true });
    }

    getHostPassword(hostId) {
      if (!this.isVaultUnlocked()) {
        throw new Error('Vault is locked.');
      }
      this._touchVaultIdleTimer();
      return this._vaultSecrets.hostPasswords[hostId] || '';
    }

    async setHostPassword(hostId, password) {
      if (!this.isVaultEnabled() || !this.isVaultUnlocked()) {
        throw new Error('Unlock or set up the Master Password Vault first.');
      }
      const host = this._data.inventory.find((h) => h.id === hostId);
      if (!host) throw new Error('Host not found.');

      const val = String(password ?? '');
      if (val) {
        this._vaultSecrets.hostPasswords[hostId] = val;
        host.hasPassword = true;
      } else {
        delete this._vaultSecrets.hostPasswords[hostId];
        host.hasPassword = false;
      }
      this._touchVaultIdleTimer();
      await this._persistVaultSecrets();
      this.bus.emit('inventory:updated', this._data.inventory);
      this.bus.emit('data:changed', { scope: 'inventory' });
    }

    getAccountPassword(accountId) {
      if (!this.isVaultUnlocked()) {
        throw new Error('Vault is locked.');
      }
      this._touchVaultIdleTimer();
      if (!this._vaultSecrets.accountPasswords) this._vaultSecrets.accountPasswords = {};
      return this._vaultSecrets.accountPasswords[accountId] || '';
    }

    async setAccountPassword(accountId, password) {
      if (!this.isVaultEnabled() || !this.isVaultUnlocked()) {
        throw new Error('Unlock or set up the Master Password Vault first.');
      }
      const acc = this._data.accounts.find((a) => a.id === accountId);
      if (!acc) throw new Error('Account not found.');

      if (!this._vaultSecrets.accountPasswords) this._vaultSecrets.accountPasswords = {};
      const val = String(password ?? '');
      if (val) {
        this._vaultSecrets.accountPasswords[accountId] = val;
        acc.hasPassword = true;
      } else {
        delete this._vaultSecrets.accountPasswords[accountId];
        acc.hasPassword = false;
      }
      this._touchVaultIdleTimer();
      await this._persistVaultSecrets();
      this.bus.emit('accounts:updated', this._data.accounts);
      this.bus.emit('data:changed', { scope: 'accounts' });
    }

    getPasswordHistory() {
      if (this.isVaultEnabled()) {
        if (!this.isVaultUnlocked()) return [];
        this._touchVaultIdleTimer();
        return this._vaultSecrets.passwordHistory;
      }
      return Array.isArray(this._data.passwordHistory) ? this._data.passwordHistory : [];
    }

    addPasswordHistory(entry) {
      if (!entry || typeof entry.value !== 'string' || !entry.value) return;
      const item = {
        id: entry.id || (this.kernel ? this.kernel.uid('pwd') : `pwd_${Date.now().toString(36)}`),
        value: entry.value,
        length: Number(entry.length) || entry.value.length,
        entropyBits: Number(entry.entropyBits) || 0,
        createdAt: entry.createdAt || new Date().toISOString()
      };

      if (this.isVaultEnabled()) {
        if (!this.isVaultUnlocked()) return;
        this._vaultSecrets.passwordHistory = [item, ...this._vaultSecrets.passwordHistory].slice(0, 20);
        this._touchVaultIdleTimer();
        this._persistVaultSecrets().catch((err) => {
          console.error('[LocalStorageService] Failed encrypting passwordHistory:', err);
        });
        this.bus.emit('utilities:passwords-updated', this._vaultSecrets.passwordHistory);
        this.bus.emit('data:changed', { scope: 'passwordHistory' });
        return;
      }

      const list = Array.isArray(this._data.passwordHistory) ? this._data.passwordHistory : [];
      this._data.passwordHistory = [item, ...list].slice(0, 20);
      this.scheduleSave('passwordHistory');
      this.bus.emit('utilities:passwords-updated', this._data.passwordHistory);
      this.bus.emit('data:changed', { scope: 'passwordHistory' });
    }

    clearPasswordHistory() {
      if (this.isVaultEnabled()) {
        if (!this.isVaultUnlocked()) return;
        this._vaultSecrets.passwordHistory = [];
        this._touchVaultIdleTimer();
        this._persistVaultSecrets().catch((err) => {
          console.error('[LocalStorageService] Failed clearing encrypted passwordHistory:', err);
        });
        this.bus.emit('utilities:passwords-updated', []);
        this.bus.emit('data:changed', { scope: 'passwordHistory' });
        return;
      }
      this._data.passwordHistory = [];
      this.scheduleSave('passwordHistory');
      this.bus.emit('utilities:passwords-updated', this._data.passwordHistory);
      this.bus.emit('data:changed', { scope: 'passwordHistory' });
    }

    scheduleSave(reason = 'auto') {
      if (!this.isConnected()) return;
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
      }
      this._saveTimer = setTimeout(() => {
        this._saveTimer = null;
        this.flushSave(reason);
      }, SAVE_DEBOUNCE_MS);
    }

    async flushSave(reason = 'flush') {
      if (!this.isConnected()) return;
      return this._enqueueWrite(async () => {
        this.bus.emit('storage:saving', { reason, timestamp: Date.now() });
        try {
          this._data.meta.updatedAt = new Date().toISOString();
          this._data.meta.revision = (Number(this._data.meta.revision) || 0) + 1;
          await this._writeDataFile();
          this.bus.emit('storage:saved', {
            timestamp: Date.now(),
            meta: { ...this._data.meta }
          });
        } catch (err) {
          this.bus.emit('storage:error', { error: err, context: 'data.json' });
          throw err;
        }
      });
    }

    async _writeDataFile() {
      const writable = await this.dataFileHandle.createWritable();
      await writable.write(JSON.stringify(this._data, null, 2) + '\n');
      await writable.close();
    }

    _enqueueWrite(fn) {
      const wrapped = async () => {
        this._activeWrites += 1;
        try {
          return await fn();
        } finally {
          this._activeWrites = Math.max(0, this._activeWrites - 1);
        }
      };
      const next = this._writeChain.then(wrapped, wrapped);
      this._writeChain = next.catch(() => {});
      return next;
    }

    _enqueueAssetWrite(fn) {
      const wrapped = async () => {
        this._activeAssetWrites += 1;
        try {
          return await fn();
        } finally {
          this._activeAssetWrites = Math.max(0, this._activeAssetWrites - 1);
        }
      };
      const next = this._assetWriteChain.then(wrapped, wrapped);
      this._assetWriteChain = next.catch(() => {});
      return next;
    }

    async drainWriteQueues() {
      await Promise.all([this._writeChain, this._assetWriteChain]);
    }

    // ------------------------------------------------------------------------
    // Markdown Notes & Folders CRUD (notes/**/*.md) with Lazy O(1) Tree Cache
    // ------------------------------------------------------------------------

    _sanitizeSegment(seg) {
      const clean = String(seg || '')
        .trim()
        .replace(/^\.+/, '')
        .replace(/[<>:"|?*\x00-\x1f\\/]+/g, '-')
        .trim();
      if (!clean || clean === '.' || clean === '..') {
        return '';
      }
      return clean;
    }

    sanitizeFolderPath(folderPath) {
      const parts = String(folderPath || '')
        .replace(/\\/g, '/')
        .split('/')
        .map((s) => this._sanitizeSegment(s))
        .filter(Boolean);
      return parts.join('/');
    }

    sanitizeNoteFilename(input) {
      const raw = String(input || '').trim().replace(/\\/g, '/');
      const rawParts = raw.split('/').filter(Boolean);
      if (rawParts.length === 0) {
        throw new Error('Note filename cannot be empty.');
      }
      const rawBase = rawParts.pop();
      const folder = rawParts.map((s) => this._sanitizeSegment(s)).filter(Boolean).join('/');
      let base = this._sanitizeSegment(rawBase);
      if (!base) {
        throw new Error('Note filename cannot be empty.');
      }
      if (!base.toLowerCase().endsWith('.md')) {
        base += '.md';
      }
      return folder ? `${folder}/${base}` : base;
    }

    _splitNotePath(notePath) {
      const safe = this.sanitizeNoteFilename(notePath);
      const idx = safe.lastIndexOf('/');
      if (idx < 0) return { folder: '', name: safe, path: safe };
      return {
        folder: safe.slice(0, idx),
        name: safe.slice(idx + 1),
        path: safe
      };
    }

    async _resolveNotesDir(folderPath, { create = false } = {}) {
      let dir = this.notesHandle;
      const clean = this.sanitizeFolderPath(folderPath);
      if (!clean) return dir;
      for (const seg of clean.split('/')) {
        dir = await dir.getDirectoryHandle(seg, { create });
      }
      return dir;
    }

    _cacheAddFolderAncestors(folderPath) {
      if (!this._notesTreeCache || !folderPath) return;
      let acc = '';
      for (const seg of folderPath.split('/').filter(Boolean)) {
        acc = acc ? `${acc}/${seg}` : seg;
        this._notesTreeCache.folders.add(acc);
      }
    }

    _cacheDeleteFolderSubtree(folderPath) {
      if (!this._notesTreeCache || !folderPath) return;
      const prefix = `${folderPath}/`;
      for (const f of Array.from(this._notesTreeCache.folders)) {
        if (f === folderPath || f.startsWith(prefix)) {
          this._notesTreeCache.folders.delete(f);
        }
      }
      for (const [p, meta] of Array.from(this._notesTreeCache.notes.entries())) {
        if (meta.folder === folderPath || meta.folder.startsWith(prefix) || p.startsWith(prefix)) {
          this._notesTreeCache.notes.delete(p);
        }
      }
    }

    _cacheUpsertNote(meta) {
      if (!this._notesTreeCache || !meta || !meta.path) return;
      if (meta.folder) this._cacheAddFolderAncestors(meta.folder);
      this._notesTreeCache.notes.set(meta.path, {
        path: meta.path,
        filename: meta.path,
        name: meta.name,
        folder: meta.folder || '',
        size: Number(meta.size) || 0,
        lastModified: Number(meta.lastModified) || Date.now()
      });
    }

    _cacheDeleteNote(safePath) {
      if (!this._notesTreeCache) return;
      this._notesTreeCache.notes.delete(safePath);
    }

    _snapshotNotesTreeCache() {
      const folders = Array.from(this._notesTreeCache.folders).sort((a, b) => a.localeCompare(b));
      const notes = Array.from(this._notesTreeCache.notes.values())
        .map((n) => ({ ...n }))
        .sort((a, b) => b.lastModified - a.lastModified || a.path.localeCompare(b.path));
      return { folders, notes };
    }

    async listNotesTree({ force = false } = {}) {
      if (!this.isConnected()) return { folders: [], notes: [] };
      if (!force && this._notesTreeCache) {
        return this._snapshotNotesTreeCache();
      }

      const folderSet = new Set();
      const fileHandles = [];

      const walkDirs = async (dirHandle, prefix) => {
        try {
          for await (const [name, handle] of dirHandle.entries()) {
            if (name.startsWith('.')) continue;
            const relPath = prefix ? `${prefix}/${name}` : name;
            try {
              if (handle.kind === 'directory') {
                folderSet.add(relPath);
                await walkDirs(handle, relPath);
              } else if (handle.kind === 'file' && name.toLowerCase().endsWith('.md')) {
                fileHandles.push({ relPath, name, folder: prefix, handle });
              }
            } catch (entryErr) {
              console.warn(`[LocalStorageService] Skipped unreadable entry "${relPath}":`, entryErr);
            }
          }
        } catch (dirErr) {
          console.warn(`[LocalStorageService] Skipped unreadable directory "${prefix || 'notes/'}":`, dirErr);
        }
      };

      await walkDirs(this.notesHandle, '');

      const notesMap = new Map();
      const CONCURRENCY = 16;
      let cursor = 0;
      const worker = async () => {
        while (cursor < fileHandles.length) {
          const item = fileHandles[cursor];
          cursor += 1;
          try {
            const file = await item.handle.getFile();
            notesMap.set(item.relPath, {
              path: item.relPath,
              filename: item.relPath,
              name: item.name,
              folder: item.folder,
              size: file.size,
              lastModified: file.lastModified
            });
          } catch (entryErr) {
            console.warn(`[LocalStorageService] Skipped unreadable entry "${item.relPath}":`, entryErr);
          }
        }
      };

      const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, fileHandles.length)) }, () => worker());
      await Promise.all(workers);

      this._notesTreeCache = { folders: folderSet, notes: notesMap };
      return this._snapshotNotesTreeCache();
    }

    async listNotes(options = {}) {
      const { notes } = await this.listNotesTree(options);
      return notes;
    }

    async createFolder(folderPath) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const safe = this.sanitizeFolderPath(folderPath);
      if (!safe) throw new Error('Folder name cannot be empty.');
      await this._enqueueWrite(async () => {
        await this._resolveNotesDir(safe, { create: true });
      });
      this._cacheAddFolderAncestors(safe);
      this.bus.emit('notes:updated', { action: 'create-folder', folder: safe });
      return safe;
    }

    async deleteFolder(folderPath) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const safe = this.sanitizeFolderPath(folderPath);
      if (!safe) throw new Error('Cannot delete root notes folder.');
      const idx = safe.lastIndexOf('/');
      const parentPath = idx < 0 ? '' : safe.slice(0, idx);
      const folderName = idx < 0 ? safe : safe.slice(idx + 1);
      await this._enqueueWrite(async () => {
        const parentDir = await this._resolveNotesDir(parentPath, { create: false });
        await parentDir.removeEntry(folderName, { recursive: true });
      });
      this._cacheDeleteFolderSubtree(safe);
      this.bus.emit('notes:updated', { action: 'delete-folder', deletedFolder: safe });
    }

    async readNote(notePath) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const { folder, name } = this._splitNotePath(notePath);
      const dir = await this._resolveNotesDir(folder, { create: false });
      const handle = await dir.getFileHandle(name);
      const file = await handle.getFile();
      return await file.text();
    }

    async writeNote(notePath, content) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const { folder, name, path: safePath } = this._splitNotePath(notePath);
      const payload = String(content ?? '');
      return this._enqueueWrite(async () => {
        this.bus.emit('storage:saving', { reason: 'note', timestamp: Date.now() });
        try {
          const dir = await this._resolveNotesDir(folder, { create: true });
          const handle = await dir.getFileHandle(name, { create: true });
          const writable = await handle.createWritable();
          await writable.write(payload);
          await writable.close();

          let size = typeof Blob !== 'undefined' ? new Blob([payload]).size : payload.length;
          let lastModified = Date.now();
          try {
            const diskFile = await handle.getFile();
            if (diskFile && typeof diskFile.size === 'number') size = diskFile.size;
            if (diskFile && typeof diskFile.lastModified === 'number') lastModified = diskFile.lastModified;
          } catch (_) {}

          this._cacheUpsertNote({ path: safePath, name, folder, size, lastModified });

          this.bus.emit('storage:saved', {
            timestamp: Date.now(),
            meta: { ...this._data.meta }
          });
          this.bus.emit('notes:updated', {
            action: 'write',
            filename: safePath,
            path: safePath,
            size,
            lastModified
          });
          return safePath;
        } catch (err) {
          this.bus.emit('storage:error', { error: err, context: safePath });
          throw err;
        }
      });
    }

    async createNote(notePath, initialContent = '') {
      const { folder, name, path: safePath } = this._splitNotePath(notePath);
      try {
        const dir = await this._resolveNotesDir(folder, { create: false });
        await dir.getFileHandle(name);
        throw new Error(`Note "${safePath}" already exists.`);
      } catch (err) {
        if (err.name !== 'NotFoundError') {
          throw err;
        }
      }
      const title = name.replace(/\.md$/i, '');
      const body = initialContent || `# ${title}\n\n`;
      await this.writeNote(safePath, body);
      return safePath;
    }

    async renameNote(oldNotePath, newNotePath) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const oldParts = this._splitNotePath(oldNotePath);
      const newParts = this._splitNotePath(newNotePath);
      if (oldParts.path === newParts.path) return newParts.path;

      // Ensure destination doesn't already exist
      try {
        const destDir = await this._resolveNotesDir(newParts.folder, { create: false });
        await destDir.getFileHandle(newParts.name);
        throw new Error(`A note named "${newParts.path}" already exists.`);
      } catch (err) {
        if (err.name !== 'NotFoundError') throw err;
      }

      const content = await this.readNote(oldParts.path);
      await this.writeNote(newParts.path, content);
      await this._enqueueWrite(async () => {
        const oldDir = await this._resolveNotesDir(oldParts.folder, { create: false });
        await oldDir.removeEntry(oldParts.name);
      });
      this._cacheDeleteNote(oldParts.path);
      this.bus.emit('notes:updated', {
        action: 'rename',
        filename: newParts.path,
        path: newParts.path,
        oldPath: oldParts.path,
        movedFrom: oldParts.path
      });
      return newParts.path;
    }

    async moveNote(oldNotePath, targetFolderPath) {
      const oldParts = this._splitNotePath(oldNotePath);
      const destFolder = this.sanitizeFolderPath(targetFolderPath);
      const nextPath = destFolder ? `${destFolder}/${oldParts.name}` : oldParts.name;
      return this.renameNote(oldParts.path, nextPath);
    }

    async deleteNote(notePath) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const { folder, name, path: safePath } = this._splitNotePath(notePath);
      await this._enqueueWrite(async () => {
        const dir = await this._resolveNotesDir(folder, { create: false });
        await dir.removeEntry(name);
      });
      this._cacheDeleteNote(safePath);
      this.bus.emit('notes:updated', { action: 'delete', deleted: safePath, path: safePath });
    }

    // ------------------------------------------------------------------------
    // Code Snippets & Commands CRUD (snippets/*.md with frontmatter)
    // ------------------------------------------------------------------------

    _slugifySnippetFilename(title) {
      const base = String(title || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
      return `${base || `snippet-${Date.now().toString(36)}`}.md`;
    }

    _quoteFrontmatterValue(val) {
      const str = String(val ?? '').replace(/\r?\n/g, ' ').trim();
      if (!str) return '""';
      if (/^[\w.\-/ ]+$/.test(str) && !/^(true|false|null|~)$/i.test(str)) {
        return str;
      }
      return JSON.stringify(str);
    }

    _unquoteFrontmatterValue(raw) {
      const s = String(raw ?? '').trim();
      if (!s) return '';
      if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        if (s.startsWith('"')) {
          try { return JSON.parse(s); } catch (_) { return s.slice(1, -1); }
        }
        return s.slice(1, -1);
      }
      return s;
    }

    _serializeSnippetMarkdown(snippet) {
      const code = String(snippet.code ?? '').replace(/\r\n?/g, '\n');
      const lang = String(snippet.language || 'bash').trim().replace(/[^a-zA-Z0-9_-]/g, '') || 'text';
      const tags = this._normalizeTags(snippet.tags);

      // Pick a fence length strictly longer than any backtick run inside code
      let maxRun = 0;
      const runs = code.match(/`+/g);
      if (runs) {
        for (const r of runs) {
          if (r.length > maxRun) maxRun = r.length;
        }
      }
      const fence = '`'.repeat(Math.max(3, maxRun + 1));

      const tagsYaml = tags.length
        ? `[${tags.map((t) => this._quoteFrontmatterValue(t)).join(', ')}]`
        : '[]';

      const lines = [
        '---',
        `id: ${this._quoteFrontmatterValue(snippet.id)}`,
        `title: ${this._quoteFrontmatterValue(snippet.title || 'Untitled Snippet')}`,
        `language: ${this._quoteFrontmatterValue(lang)}`,
        `tags: ${tagsYaml}`,
        `description: ${this._quoteFrontmatterValue(snippet.description || '')}`,
        `createdAt: ${this._quoteFrontmatterValue(snippet.createdAt || new Date().toISOString())}`,
        `updatedAt: ${this._quoteFrontmatterValue(snippet.updatedAt || new Date().toISOString())}`,
        '---',
        '',
        `${fence}${lang}`,
        code,
        fence,
        ''
      ];
      return lines.join('\n');
    }

    _parseSnippetMarkdown(filename, rawText, lastModified = Date.now()) {
      const text = String(rawText ?? '').replace(/\r\n?/g, '\n');
      const fallbackTitle = String(filename || 'snippet.md').replace(/\.md$/i, '');
      const meta = {};
      let body = text;

      if (text.startsWith('---\n')) {
        const endIdx = text.indexOf('\n---\n', 4);
        const endAtEof = endIdx < 0 && text.endsWith('\n---') ? text.length - 4 : -1;
        const closePos = endIdx >= 0 ? endIdx : endAtEof;
        if (closePos >= 4) {
          const fmText = text.slice(4, closePos);
          body = endIdx >= 0 ? text.slice(endIdx + 5) : '';
          for (const line of fmText.split('\n')) {
            const sep = line.indexOf(':');
            if (sep <= 0) continue;
            const key = line.slice(0, sep).trim();
            const val = line.slice(sep + 1).trim();
            if (key === 'tags') {
              if (val.startsWith('[') && val.endsWith(']')) {
                const inner = val.slice(1, -1).trim();
                if (!inner) {
                  meta.tags = [];
                } else {
                  meta.tags = inner.split(',').map((t) => this._unquoteFrontmatterValue(t));
                }
              } else {
                meta.tags = val.split(',').map((t) => this._unquoteFrontmatterValue(t));
              }
            } else {
              meta[key] = this._unquoteFrontmatterValue(val);
            }
          }
        }
      }

      const trimmedBody = body.trim();
      let code = trimmedBody;
      let fenceLang = '';
      const openMatch = trimmedBody.match(/^(`{3,})([a-zA-Z0-9_-]*)\n([\s\S]*)$/);
      if (openMatch) {
        const fence = openMatch[1];
        fenceLang = openMatch[2] || '';
        const rest = openMatch[3];
        const closeRe = new RegExp(`\\n${fence}\\s*$`);
        if (closeRe.test(rest)) {
          code = rest.replace(closeRe, '');
        } else if (rest.trim() === fence) {
          code = '';
        }
      }

      const isoMod = new Date(lastModified).toISOString();
      return {
        id: meta.id || filename,
        filename,
        title: meta.title || fallbackTitle,
        language: meta.language || fenceLang || 'text',
        tags: this._normalizeTags(meta.tags),
        description: meta.description || '',
        code,
        createdAt: meta.createdAt || isoMod,
        updatedAt: meta.updatedAt || isoMod,
        lastModified
      };
    }

    async listSnippets() {
      if (!this.isConnected()) return [];
      const items = [];
      try {
        for await (const [name, handle] of this.snippetsHandle.entries()) {
          if (name.startsWith('.') || handle.kind !== 'file' || !name.toLowerCase().endsWith('.md')) {
            continue;
          }
          try {
            const file = await handle.getFile();
            const text = await file.text();
            items.push(this._parseSnippetMarkdown(name, text, file.lastModified));
          } catch (entryErr) {
            console.warn(`[LocalStorageService] Skipped unreadable snippet "${name}":`, entryErr);
          }
        }
      } catch (dirErr) {
        console.warn('[LocalStorageService] Failed reading snippets/ directory:', dirErr);
      }
      items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.title.localeCompare(b.title));
      return items;
    }

    async _generateUniqueSnippetFilename(title) {
      const baseSlug = this._slugifySnippetFilename(title).replace(/\.md$/i, '');
      let candidate = `${baseSlug}.md`;
      let counter = 1;
      while (true) {
        try {
          await this.snippetsHandle.getFileHandle(candidate);
          candidate = `${baseSlug}-${counter}.md`;
          counter += 1;
        } catch (err) {
          if (err.name === 'NotFoundError') return candidate;
          throw err;
        }
      }
    }

    async saveSnippet(snippetInput) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const now = new Date().toISOString();
      const isExisting = Boolean(snippetInput.filename);
      const filename = isExisting
        ? this._sanitizeSegment(snippetInput.filename).replace(/(\.md)?$/i, '.md')
        : await this._generateUniqueSnippetFilename(snippetInput.title);

      const record = {
        id: snippetInput.id || (this.kernel ? this.kernel.uid('snp') : `snp_${Date.now().toString(36)}`),
        filename,
        title: String(snippetInput.title || 'Untitled Snippet').trim() || 'Untitled Snippet',
        language: String(snippetInput.language || 'bash').trim() || 'bash',
        tags: this._normalizeTags(snippetInput.tags),
        description: String(snippetInput.description || '').trim(),
        code: String(snippetInput.code ?? ''),
        createdAt: snippetInput.createdAt || now,
        updatedAt: now
      };

      const serialized = this._serializeSnippetMarkdown(record);

      await this._enqueueWrite(async () => {
        this.bus.emit('storage:saving', { reason: 'snippet', timestamp: Date.now() });
        try {
          const handle = await this.snippetsHandle.getFileHandle(filename, { create: true });
          const writable = await handle.createWritable();
          await writable.write(serialized);
          await writable.close();
          this.bus.emit('storage:saved', {
            timestamp: Date.now(),
            meta: { ...this._data.meta }
          });
          this.bus.emit('snippets:updated', { filename, id: record.id });
        } catch (err) {
          this.bus.emit('storage:error', { error: err, context: `snippets/${filename}` });
          throw err;
        }
      });

      return record;
    }

    async readSnippetRaw(filename) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const safeName = this._sanitizeSegment(filename);
      if (!safeName) throw new Error('Invalid snippet filename.');
      const handle = await this.snippetsHandle.getFileHandle(safeName);
      const file = await handle.getFile();
      return await file.text();
    }

    async deleteSnippet(filename) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const safeName = this._sanitizeSegment(filename);
      if (!safeName) throw new Error('Invalid snippet filename.');
      await this._enqueueWrite(async () => {
        await this.snippetsHandle.removeEntry(safeName);
      });
      this.bus.emit('snippets:updated', { deleted: safeName });
    }

    // ------------------------------------------------------------------------
    // Binary Asset Persistence (assets/) & Ref-Counted ObjectURL Management
    // ------------------------------------------------------------------------

    _mimeToExt(mimeType) {
      const map = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/jpg': 'jpg',
        'image/gif': 'gif',
        'image/webp': 'webp',
        'image/bmp': 'bmp'
      };
      return map[String(mimeType || '').toLowerCase()] || 'png';
    }

    async _isSvgBlob(blob) {
      const mime = String(blob?.type || '').toLowerCase();
      if (mime.includes('svg')) return true;
      try {
        let head = '';
        if (typeof blob.slice === 'function' && typeof blob.slice(0, 512).text === 'function') {
          head = await blob.slice(0, 512).text();
        } else if (typeof blob.text === 'function') {
          head = (await blob.text()).slice(0, 512);
        } else if (typeof blob.arrayBuffer === 'function') {
          const buf = await blob.arrayBuffer();
          head = new TextDecoder().decode(new Uint8Array(buf).slice(0, 512));
        }
        const trimmed = String(head || '').trim().toLowerCase();
        if (trimmed.startsWith('<svg') || (trimmed.startsWith('<?xml') && trimmed.includes('<svg'))) {
          return true;
        }
      } catch (_) {}
      return false;
    }

    _randomHex4() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
          const b = new Uint8Array(2);
          crypto.getRandomValues(b);
          return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
        }
      } catch (_) {}
      return Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
    }

    async _generateUniqueAssetName(mimeType, assetsRoot = null, shardByMonth = true) {
      const root = assetsRoot || this.assetsHandle;
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const monthDir = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
      const stamp =
        `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_` +
        `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const ext = this._mimeToExt(mimeType);
      const targetDir = shardByMonth
        ? await root.getDirectoryHandle(monthDir, { create: true })
        : root;

      for (let attempt = 0; attempt < 24; attempt += 1) {
        const suffix = this._randomHex4();
        const fileName = `img_${stamp}_${suffix}.${ext}`;
        try {
          await targetDir.getFileHandle(fileName);
        } catch (err) {
          if (err.name === 'NotFoundError') {
            return {
              dir: targetDir,
              fileName,
              relPath: shardByMonth ? `assets/${monthDir}/${fileName}` : `assets/${fileName}`
            };
          }
          throw err;
        }
      }
      const fallbackName = `img_${stamp}_${Date.now().toString(36).slice(-4)}.${ext}`;
      return {
        dir: targetDir,
        fileName: fallbackName,
        relPath: shardByMonth ? `assets/${monthDir}/${fallbackName}` : `assets/${fallbackName}`
      };
    }

    _normalizeAssetRelPath(relativePath) {
      const raw = String(relativePath || '').trim().replace(/\\/g, '/');
      // Strip leading ./ or ../ segments ONLY before a leading assets/ prefix
      const clean = raw.replace(/^(?:\.\.?\/)+(?=assets\/)/, '');
      if (!clean.startsWith('assets/')) return null;
      const subpath = clean.slice('assets/'.length);
      if (!subpath || subpath.includes('..') || subpath.startsWith('/')) return null;
      const parts = subpath.split('/').filter(Boolean);
      if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null;
      return `assets/${parts.join('/')}`;
    }

    async _resolveAssetHandle(relativePath) {
      if (!this.isConnected()) return null;
      const clean = this._normalizeAssetRelPath(relativePath);
      if (!clean) return null;
      const parts = clean.slice('assets/'.length).split('/').filter(Boolean);
      let dir = this.assetsHandle;
      for (let i = 0; i < parts.length - 1; i += 1) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      const fileHandle = await dir.getFileHandle(parts[parts.length - 1]);
      return { clean, dir, fileName: parts[parts.length - 1], fileHandle };
    }

    /**
     * Save a pasted image blob into assets/ (monthly sharded by default) and return a strict POSIX relative path.
     * Supports both legacy string explicitFilename and options object { explicitFilename, shardByMonth }.
     */
    async saveAsset(blob, explicitFilenameOrOptions = '') {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      if (!(blob instanceof Blob)) throw new Error('Expected a binary Blob for asset.');
      if (await this._isSvgBlob(blob)) {
        throw new Error('SVG images are blocked for security reasons.');
      }

      const opts = typeof explicitFilenameOrOptions === 'string'
        ? { explicitFilename: explicitFilenameOrOptions, shardByMonth: !explicitFilenameOrOptions }
        : {
          explicitFilename: String(explicitFilenameOrOptions?.explicitFilename || ''),
          shardByMonth: explicitFilenameOrOptions?.shardByMonth !== false
        };

      const assetsRoot = this.assetsHandle;

      return this._enqueueAssetWrite(async () => {
        if (this._activeWrites === 0) {
          this.bus.emit('storage:saving', { reason: 'asset', timestamp: Date.now() });
        }
        let targetRelPath = 'assets/';
        try {
          let targetDir = assetsRoot;
          let targetFileName = '';

          if (opts.explicitFilename) {
            const safeParts = opts.explicitFilename
              .replace(/\\/g, '/')
              .split('/')
              .map((s) => this._sanitizeSegment(s))
              .filter(Boolean);
            if (safeParts.length === 0) throw new Error('Invalid explicit asset filename.');
            if (safeParts[0].toLowerCase() === 'assets') safeParts.shift();
            targetFileName = safeParts.pop();
            if (/\.svg$/i.test(targetFileName)) {
              throw new Error('SVG images are blocked for security reasons.');
            }
            for (const sub of safeParts) {
              targetDir = await targetDir.getDirectoryHandle(sub, { create: true });
            }
            targetRelPath = safeParts.length > 0
              ? `assets/${safeParts.join('/')}/${targetFileName}`
              : `assets/${targetFileName}`;
          } else {
            const generated = await this._generateUniqueAssetName(blob.type, assetsRoot, opts.shardByMonth);
            targetDir = generated.dir;
            targetFileName = generated.fileName;
            targetRelPath = generated.relPath;
          }

          const handle = await targetDir.getFileHandle(targetFileName, { create: true });
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();

          if (this._activeWrites === 0) {
            this.bus.emit('storage:saved', {
              timestamp: Date.now(),
              meta: { ...this._data.meta }
            });
          }
          return targetRelPath;
        } catch (err) {
          this.bus.emit('storage:error', { error: err, context: targetRelPath });
          throw err;
        }
      });
    }

    /**
     * Acquire a ref-counted ObjectURL for a POSIX relative asset path (flat assets/ or sharded assets/YYYY-MM/).
     */
    async acquireAssetUrl(relativePath) {
      if (!this.isConnected()) return null;
      const clean = this._normalizeAssetRelPath(relativePath);
      if (!clean) return null;

      const cached = this._assetUrlCache.get(clean);
      if (cached) {
        cached.refCount += 1;
        return cached.url;
      }

      try {
        const resolved = await this._resolveAssetHandle(clean);
        if (!resolved) return null;
        const file = await resolved.fileHandle.getFile();
        const objectUrl = URL.createObjectURL(file);
        this._assetUrlCache.set(clean, { url: objectUrl, refCount: 1 });
        return objectUrl;
      } catch (_) {
        return null;
      }
    }

    /**
     * Decrement refCount for a single cached asset and revoke its ObjectURL when refCount reaches 0.
     */
    releaseAssetUrl(relativePath) {
      const clean = this._normalizeAssetRelPath(relativePath);
      if (!clean) return;
      const cached = this._assetUrlCache.get(clean);
      if (!cached) return;
      cached.refCount -= 1;
      if (cached.refCount <= 0) {
        try {
          URL.revokeObjectURL(cached.url);
        } catch (_) {}
        this._assetUrlCache.delete(clean);
      }
    }

    /**
     * Backward-compatible alias for acquiring a cached ObjectURL.
     */
    async resolveAssetUrl(relativePath) {
      return this.acquireAssetUrl(relativePath);
    }

    /**
     * Revoke all cached ObjectURLs to prevent memory leaks when switching notes or workspaces.
     */
    revokeAssetUrls() {
      for (const entry of this._assetUrlCache.values()) {
        try {
          URL.revokeObjectURL(entry.url);
        } catch (_) {}
      }
      this._assetUrlCache.clear();
    }

    async readAssetBlob(relativePath) {
      try {
        const resolved = await this._resolveAssetHandle(relativePath);
        if (!resolved) return null;
        return await resolved.fileHandle.getFile();
      } catch (_) {
        return null;
      }
    }

    async assetExists(relativePath) {
      try {
        const resolved = await this._resolveAssetHandle(relativePath);
        return Boolean(resolved && resolved.fileHandle);
      } catch (_) {
        return false;
      }
    }

    async listAssetsRecursive() {
      if (!this.isConnected()) return [];
      const assets = [];
      const walk = async (dirHandle, prefix) => {
        try {
          for await (const [name, handle] of dirHandle.entries()) {
            if (name.startsWith('.')) continue;
            const relPath = prefix ? `${prefix}/${name}` : `assets/${name}`;
            try {
              if (handle.kind === 'directory') {
                await walk(handle, relPath);
              } else if (handle.kind === 'file') {
                const file = await handle.getFile();
                assets.push({
                  path: relPath,
                  size: file.size || 0,
                  lastModified: file.lastModified || 0
                });
              }
            } catch (entryErr) {
              console.warn(`[LocalStorageService] Skipped unreadable asset "${relPath}":`, entryErr);
            }
          }
        } catch (dirErr) {
          console.warn(`[LocalStorageService] Skipped unreadable asset dir "${prefix || 'assets/'}":`, dirErr);
        }
      };
      await walk(this.assetsHandle, '');
      assets.sort((a, b) => a.path.localeCompare(b.path));
      return assets;
    }

    async deleteAsset(relativePath) {
      if (!this.isConnected()) throw new Error('Workspace not connected.');
      const clean = this._normalizeAssetRelPath(relativePath);
      if (!clean) throw new Error(`Invalid asset path: ${relativePath}`);
      const assetsRoot = this.assetsHandle;

      return this._enqueueAssetWrite(async () => {
        const parts = clean.slice('assets/'.length).split('/').filter(Boolean);
        let dir = assetsRoot;
        for (let i = 0; i < parts.length - 1; i += 1) {
          dir = await dir.getDirectoryHandle(parts[i]);
        }
        const fileName = parts[parts.length - 1];
        await dir.removeEntry(fileName);
        const cached = this._assetUrlCache.get(clean);
        if (cached) {
          try { URL.revokeObjectURL(cached.url); } catch (_) {}
          this._assetUrlCache.delete(clean);
        }
      });
    }

    // ------------------------------------------------------------------------
    // Optional Sample Data Seeding for First-Run Evaluation
    // ------------------------------------------------------------------------

    async seedSampleData() {
      if (!this.isConnected()) return;

      const addDaysIso = (days) => {
        const d = new Date();
        d.setDate(d.getDate() + days);
        return d.toISOString().slice(0, 10);
      };

      const sampleHosts = [
        {
          id: this.kernel.uid('srv'),
          hostname: 'prod-edge-01',
          ip: '10.0.1.10',
          sshUser: 'root',
          sshPort: 22,
          osModel: 'Ubuntu 24.04 LTS',
          environment: 'Prod',
          tags: ['nginx', 'tls', 'edge'],
          expiryDate: addDaysIso(11),
          notes: 'Primary Nginx reverse proxy — TLS wildcard cert renewal due'
        },
        {
          id: this.kernel.uid('srv'),
          hostname: 'prod-db-01',
          ip: '10.0.1.24',
          sshUser: 'opsadmin',
          sshPort: 2222,
          osModel: 'Debian 12 / NVMe RAID10',
          environment: 'Prod',
          tags: ['postgres', 'database'],
          expiryDate: addDaysIso(26),
          notes: 'PostgreSQL 16 primary; hardware support contract expiring'
        },
        {
          id: this.kernel.uid('srv'),
          hostname: 'uat-k8s-node01',
          ip: '10.0.20.15',
          sshUser: 'ubuntu',
          sshPort: 22,
          osModel: 'Rocky Linux 9.4',
          environment: 'UAT',
          tags: ['k8s', 'worker'],
          expiryDate: addDaysIso(140),
          notes: 'UAT worker node for pre-release smoke tests'
        },
        {
          id: this.kernel.uid('srv'),
          hostname: 'infra-bastion-01',
          ip: '172.16.0.5',
          sshUser: 'jump',
          sshPort: 2200,
          osModel: 'Alpine Linux 3.20',
          environment: 'Infra',
          tags: ['bastion', 'wireguard', 'ssh'],
          expiryDate: addDaysIso(310),
          notes: 'WireGuard + SSH jump host'
        }
      ];

      const sampleTasks = [
        {
          id: this.kernel.uid('tsk'),
          title: 'Renew wildcard TLS cert on edge proxy',
          description: 'Run certbot DNS-01 verification and reload nginx cleanly.',
          status: 'todo',
          priority: 'P1',
          hostname: 'prod-edge-01',
          dueDate: addDaysIso(3)
        },
        {
          id: this.kernel.uid('tsk'),
          title: 'Audit pg_hba.conf & rotate replication token',
          description: 'Verify SCRAM-SHA-256 enforcement across all replicas.',
          status: 'in-progress',
          priority: 'P2',
          hostname: 'prod-db-01',
          dueDate: addDaysIso(5)
        },
        {
          id: this.kernel.uid('tsk'),
          title: 'Upgrade kubelet to 1.31.x on UAT cluster',
          description: 'Drain node, patch packages, uncordon and verify pods.',
          status: 'todo',
          priority: 'P3',
          hostname: 'uat-k8s-node01',
          dueDate: addDaysIso(10)
        },
        {
          id: this.kernel.uid('tsk'),
          title: 'Enable fail2ban SSH jail on bastion',
          description: 'Verified 5-minute ban after 4 failed attempts.',
          status: 'done',
          priority: 'P2',
          hostname: 'infra-bastion-01',
          dueDate: addDaysIso(-2)
        }
      ];

      for (const h of sampleHosts) this._data.inventory.push(h);
      for (const t of sampleTasks) this._data.tasks.push(t);

      const sampleNote = [
        '# Prod Edge Nginx & TLS Runbook',
        '',
        'Quick verification checklist before reloading `prod-edge-01`:',
        '',
        '- [x] Confirm backup of `/etc/nginx/sites-enabled/`',
        '- [ ] Test configuration syntax before reload',
        '- [ ] Verify TLS handshake & chain expiration',
        '',
        '```bash',
        'ssh -p 22 root@10.0.1.10',
        'nginx -t && systemctl reload nginx',
        'openssl s_client -connect 10.0.1.10:443 -servername edge.internal </dev/null 2>/dev/null | openssl x509 -noout -dates',
        '```',
        '',
        '> Tip: Press `Ctrl+V` inside this editor to paste a screenshot directly into `assets/` with a portable relative path.',
        ''
      ].join('\n');

      try {
        await this.createNote('prod-edge-tls-runbook.md', sampleNote);
      } catch (_) {
        // Ignore if runbook already exists
      }

      await this.flushSave('seed');
      this.bus.emit('tasks:updated', this._data.tasks);
      this.bus.emit('inventory:updated', this._data.inventory);
      this.bus.emit('data:changed', { scope: 'all' });
    }

    // ------------------------------------------------------------------------
    // IndexedDB Helper (Stores DirectoryHandle Reference Only)
    // ------------------------------------------------------------------------

    _openHandleDb() {
      return new Promise((resolve, reject) => {
        if (!('indexedDB' in window)) {
          return reject(new Error('IndexedDB unavailable'));
        }
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    async _rememberHandle(handle) {
      try {
        const db = await this._openHandleDb();
        await new Promise((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(handle, IDB_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      } catch (_) {
        // Non-fatal if browser restricts IndexedDB handle persistence
      }
    }

    async _loadRememberedHandle() {
      try {
        const db = await this._openHandleDb();
        const handle = await new Promise((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => reject(req.error);
        });
        db.close();
        return handle;
      } catch (_) {
        return null;
      }
    }
  }

  window.LocalStorageService = LocalStorageService;

  if (window.EventBus && window.AppKernel) {
    const storageService = new LocalStorageService(window.EventBus, window.AppKernel);
    window.StorageService = storageService;
    window.AppKernel.setStorageService(storageService);
  }
})();
