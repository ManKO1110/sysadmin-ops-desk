'use strict';

/**
 * Zero-dependency regression smoke test suite for SysAdmin Ops Desk.
 * Run with: node tests/smoke-test.js
 */

const assert = require('assert');
const nodeCrypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

class MockFileHandle {
  constructor(name, content = '') {
    this.kind = 'file';
    this.name = name;
    this._content = content;
    this._lastModified = Date.now();
    this._broken = false;
  }
  async getFile() {
    if (this._broken) throw new Error('Simulated unreadable file');
    const content = this._content;
    return {
      size: Buffer.byteLength(typeof content === 'string' ? content : String(content)),
      lastModified: this._lastModified,
      text: async () => (typeof content === 'string' ? content : String(content))
    };
  }
  async createWritable() {
    return {
      write: async (data) => {
        this._content = typeof data === 'string' ? data : (data && data._mockBytes ? data._mockBytes : String(data));
        this._lastModified = Date.now();
      },
      close: async () => {}
    };
  }
}

class MockDirectoryHandle {
  constructor(name) {
    this.kind = 'directory';
    this.name = name;
    this._entries = new Map();
    this._permState = 'granted';
    this._requestPermCalls = 0;
  }
  async queryPermission() {
    return this._permState;
  }
  async requestPermission() {
    this._requestPermCalls += 1;
    this._permState = 'granted';
    return 'granted';
  }
  async getDirectoryHandle(name, opts = {}) {
    const existing = this._entries.get(name);
    if (existing) {
      if (existing.kind !== 'directory') throw Object.assign(new Error('TypeMismatchError'), { name: 'TypeMismatchError' });
      return existing;
    }
    if (!opts.create) throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
    const dir = new MockDirectoryHandle(name);
    this._entries.set(name, dir);
    return dir;
  }
  async getFileHandle(name, opts = {}) {
    const existing = this._entries.get(name);
    if (existing) {
      if (existing.kind !== 'file') throw Object.assign(new Error('TypeMismatchError'), { name: 'TypeMismatchError' });
      return existing;
    }
    if (!opts.create) throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
    const file = new MockFileHandle(name, '');
    this._entries.set(name, file);
    return file;
  }
  async removeEntry(name) {
    if (!this._entries.has(name)) throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
    this._entries.delete(name);
  }
  async *entries() {
    for (const pair of this._entries.entries()) {
      yield pair;
    }
  }
}

function createSandbox() {
  const revokedUrls = [];
  let urlSeq = 0;
  const listeners = new Map();
  const toasts = [];
  const modules = new Map();

  class FakeBlob {
    constructor(parts, opts = {}) {
      this._mockBytes = parts.map((p) => (typeof p === 'string' ? p : String(p))).join('');
      this.type = opts.type || 'image/png';
      this.size = Buffer.byteLength(this._mockBytes);
    }
    async text() {
      return this._mockBytes;
    }
    async arrayBuffer() {
      const buf = Buffer.from(this._mockBytes, 'utf8');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    slice(start = 0, end = this._mockBytes.length) {
      return new FakeBlob([this._mockBytes.slice(start, end)], { type: this.type });
    }
  }

  const bus = {
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
      return () => listeners.get(evt)?.delete(fn);
    },
    emit(evt, payload) {
      for (const fn of Array.from(listeners.get(evt) || [])) fn(payload);
    }
  };

  let uidSeq = 1;
  const kernel = {
    version: '1.2.0',
    activeModuleId: 'notes',
    uid(prefix) { return `${prefix}_test_${uidSeq++}`; },
    toast(msg, type) { toasts.push({ msg, type }); },
    setStorageService(svc) { this.storage = svc; },
    registerModule(mod) { if (mod && mod.id) modules.set(mod.id, mod); },
    escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }
  };

  class SandboxURL extends URL {}
  SandboxURL.createObjectURL = () => `blob:mock-${++urlSeq}`;
  SandboxURL.revokeObjectURL = (u) => revokedUrls.push(u);

  const sandbox = {
    window: {},
    document: { addEventListener() {}, removeEventListener() {} },
    addEventListener() {},
    removeEventListener() {},
    Blob: FakeBlob,
    crypto: nodeCrypto.webcrypto,
    URL: SandboxURL,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Uint32Array,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary')
  };
  sandbox.window = sandbox;
  sandbox.window.EventBus = bus;
  sandbox.window.AppKernel = kernel;
  sandbox.window.showDirectoryPicker = async () => new MockDirectoryHandle('picked');

  const orderedScripts = [
    'storage.js',
    'syntax.js',
    'inventory.js',
    'notes-schema.js',
    'notes-codec.js',
    'notes-islands.js',
    'notes-media.js',
    'notes-editor.js',
    'notes.js',
    'utilities.js',
    'timeoff.js',
    'accounts.js',
    'calendar.js'
  ];
  for (const file of orderedScripts) {
    const code = fs.readFileSync(path.join(ROOT, 'js', file), 'utf8');
    vm.runInNewContext(code, sandbox, { filename: `js/${file}` });
  }

  return {
    storage: sandbox.window.StorageService,
    syntax: sandbox.window.SyntaxHighlighter,
    inventoryUtils: sandbox.window.InventoryUtils,
    notesSchema: sandbox.window.NotesSchema,
    notesCodec: sandbox.window.NotesCodec,
    notesMedia: sandbox.window.NotesMedia,
    notesModule: modules.get('notes'),
    timeoffCalc: sandbox.window.TimeoffCalc,
    timeoffModule: modules.get('timeoff'),
    accountsUtils: sandbox.window.AccountsUtils,
    accountsModule: modules.get('accounts'),
    calendarUtils: sandbox.window.CalendarUtils,
    calendarModule: modules.get('calendar'),
    utils: sandbox.window.OpsUtilities,
    bus,
    kernel,
    toasts,
    revokedUrls,
    FakeBlob
  };
}

async function runTests() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  };

  console.log('Running SysAdmin Ops Desk regression smoke tests...\n');

  await test('1. All JS files and inline index.html scripts parse cleanly', async () => {
    const jsDir = path.join(ROOT, 'js');
    for (const f of fs.readdirSync(jsDir).filter((n) => n.endsWith('.js'))) {
      new vm.Script(fs.readFileSync(path.join(jsDir, f), 'utf8'), { filename: f });
    }
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const scripts = [...html.matchAll(/<script>\s*([\s\S]*?)\s*<\/script>/g)];
    assert.ok(scripts.length >= 2, 'Expected inline scripts in index.html');
    scripts.forEach((m, idx) => {
      new vm.Script(m[1], { filename: `index.html#script-${idx + 1}` });
    });
  });

  await test('2. Fresh workspace initializes data.json, notes/, and assets/', async () => {
    const { storage } = createSandbox();
    const dir = new MockDirectoryHandle('fresh-ops');
    await storage._mountHandle(dir);
    assert.strictEqual(storage.isConnected(), true);
    assert.strictEqual(storage.getWorkspaceName(), 'fresh-ops');
    assert.deepStrictEqual(Array.from(storage.getEnvironments()), ['Prod', 'UAT', 'Dev', 'Infra']);
    assert.ok(dir._entries.has('data.json'));
    assert.ok(dir._entries.has('notes'));
    assert.ok(dir._entries.has('snippets'));
    assert.ok(dir._entries.has('assets'));
  });

  await test('3. Legacy v1.0.0 data.json with missing fields & null items normalizes safely', async () => {
    const { storage } = createSandbox();
    const dir = new MockDirectoryHandle('legacy-v100');
    const dataFile = await dir.getFileHandle('data.json', { create: true });
    const w = await dataFile.createWritable();
    await w.write(JSON.stringify({
      meta: { schemaVersion: '1.0.0', appVersion: '1.0.0' },
      settings: { expiryWarningDays: 30 },
      tasks: [
        null,
        { title: 'Old task without id', status: 'in_progress', priority: 'p1' },
        { id: 't2', title: 'Done task', status: 'completed', priority: 'INVALID' }
      ],
      inventory: [
        null,
        { hostname: 'legacy-box', ip: '10.0.0.5', environment: 'CustomDMZ', sshPort: 'bad' }
      ]
    }));
    await w.close();

    await storage._mountHandle(dir);
    const tasks = storage.getTasks();
    assert.strictEqual(tasks.length, 2);
    assert.ok(tasks[0].id);
    assert.strictEqual(tasks[0].status, 'in-progress');
    assert.strictEqual(tasks[0].priority, 'P1');
    assert.strictEqual(tasks[1].status, 'done');
    assert.strictEqual(tasks[1].priority, 'P3');

    const inv = storage.getInventory();
    assert.strictEqual(inv.length, 1);
    assert.ok(inv[0].id);
    assert.strictEqual(inv[0].sshPort, 22);
    assert.deepStrictEqual(Array.from(inv[0].tags), []);
    assert.ok(storage.getEnvironments().includes('CustomDMZ'));
  });

  await test('4. Future v2.0.0 unknown top-level keys & host fields are preserved', async () => {
    const { storage } = createSandbox();
    const dir = new MockDirectoryHandle('future-v200');
    const dataFile = await dir.getFileHandle('data.json', { create: true });
    const w = await dataFile.createWritable();
    await w.write(JSON.stringify({
      meta: { schemaVersion: '2.0.0', appVersion: '2.0.0' },
      futurePluginData: [{ key: 'keep-me' }],
      tasks: [{ id: 't1', title: 'Keep extra', customField: 42 }],
      inventory: [{ id: 'h1', hostname: 'box1', ip: '10.1.1.1', tags: ['web'], rackUnit: 'U14' }]
    }));
    await w.close();

    await storage._mountHandle(dir);
    assert.strictEqual(JSON.stringify(storage.getData().futurePluginData), JSON.stringify([{ key: 'keep-me' }]));
    assert.strictEqual(storage.getTasks()[0].customField, 42);
    assert.strictEqual(storage.getInventory()[0].rackUnit, 'U14');
  });

  await test('5. Corrupt data.json recovers non-destructively with backup file', async () => {
    const { storage, toasts } = createSandbox();
    const dir = new MockDirectoryHandle('corrupt-ops');
    const dataFile = await dir.getFileHandle('data.json', { create: true });
    const w = await dataFile.createWritable();
    await w.write('{broken json');
    await w.close();

    await storage._mountHandle(dir);
    assert.strictEqual(storage.isConnected(), true);
    const bakNames = Array.from(dir._entries.keys()).filter((k) => k.startsWith('data.json.corrupt_'));
    assert.strictEqual(bakNames.length, 1);
    assert.ok(toasts.some((t) => t.type === 'warning'));
  });

  await test('6. Notes folder tree, file move, and unreadable file resilience', async () => {
    const { storage } = createSandbox();
    const dir = new MockDirectoryHandle('notes-tree-ops');
    await storage._mountHandle(dir);

    await storage.createFolder('linux/nginx');
    await storage.createFolder('k8s');
    const created = await storage.createNote('linux/nginx/tls.md', '# TLS Guide\n');
    assert.strictEqual(created, 'linux/nginx/tls.md');

    const moved = await storage.moveNote('linux/nginx/tls.md', 'k8s');
    assert.strictEqual(moved, 'k8s/tls.md');
    assert.strictEqual(await storage.readNote('k8s/tls.md'), '# TLS Guide\n');

    const movedRoot = await storage.moveNote('k8s/tls.md', '');
    assert.strictEqual(movedRoot, 'tls.md');

    // Inject an unreadable file into notes/ and ensure listNotesTree still succeeds
    const brokenFile = await storage.notesHandle.getFileHandle('locked.md', { create: true });
    brokenFile._broken = true;
    const tree = await storage.listNotesTree();
    assert.ok(tree.folders.includes('linux'));
    assert.ok(tree.folders.includes('linux/nginx'));
    assert.ok(tree.folders.includes('k8s'));
    assert.ok(tree.notes.some((n) => n.path === 'tls.md'));
  });

  await test('7. Asset save uses monthly sharded POSIX relative paths, resolves legacy flat assets, and revokes ObjectURLs', async () => {
    const { storage, revokedUrls, FakeBlob } = createSandbox();
    const dir = new MockDirectoryHandle('assets-ops');
    await storage._mountHandle(dir);

    const rel = await storage.saveAsset(new FakeBlob(['pngdata'], { type: 'image/png' }));
    assert.ok(/^assets\/\d{4}-\d{2}\/img_\d{8}_\d{6}_[a-f0-9]{4}\.png$/.test(rel), `Unexpected sharded path: ${rel}`);
    const url = await storage.resolveAssetUrl(rel);
    assert.ok(url && url.startsWith('blob:'));

    // Legacy flat asset path remains readable
    const flatRel = await storage.saveAsset(new FakeBlob(['legacy'], { type: 'image/png' }), 'legacy_flat.png');
    assert.strictEqual(flatRel, 'assets/legacy_flat.png');
    const flatUrl = await storage.resolveAssetUrl(flatRel);
    assert.ok(flatUrl && flatUrl.startsWith('blob:'));

    storage.revokeAssetUrls();
    assert.strictEqual(revokedUrls.length, 2);
  });

  await test('8. Snippets frontmatter CRUD handles backticks, --- lines, {{vars}}, malformed & unreadable files', async () => {
    const { storage } = createSandbox();
    const dir = new MockDirectoryHandle('snippets-ops');
    await storage._mountHandle(dir);

    const trickyCode = "docker ps --format '{{.Names}}'\n---\n```nested```\necho done";
    const saved = await storage.saveSnippet({
      title: 'Docker Names: List & Check',
      language: 'bash',
      tags: 'docker, #containers, ops',
      description: 'List running container names: quick check',
      code: trickyCode
    });
    assert.strictEqual(saved.filename, 'docker-names-list-check.md');
    assert.deepStrictEqual(Array.from(saved.tags), ['docker', 'containers', 'ops']);

    // Hand-edited snippet without frontmatter
    const rawHandle = await storage.snippetsHandle.getFileHandle('manual-note.md', { create: true });
    const rw = await rawHandle.createWritable();
    await rw.write('journalctl -u nginx -n 50 --no-pager');
    await rw.close();

    // Unreadable snippet file should be skipped safely
    const brokenHandle = await storage.snippetsHandle.getFileHandle('broken.md', { create: true });
    brokenHandle._broken = true;

    const list = await storage.listSnippets();
    assert.strictEqual(list.length, 2);
    const parsedDocker = list.find((s) => s.filename === 'docker-names-list-check.md');
    assert.ok(parsedDocker);
    assert.strictEqual(parsedDocker.title, 'Docker Names: List & Check');
    assert.strictEqual(parsedDocker.code, trickyCode);
    assert.deepStrictEqual(Array.from(parsedDocker.tags), ['docker', 'containers', 'ops']);

    const rawDockerMd = await storage.readSnippetRaw('docker-names-list-check.md');
    assert.ok(rawDockerMd.startsWith('---\n') && rawDockerMd.includes('title: "Docker Names: List & Check"'));

    const parsedManual = list.find((s) => s.filename === 'manual-note.md');
    assert.ok(parsedManual);
    assert.strictEqual(parsedManual.title, 'manual-note');
    assert.strictEqual(parsedManual.code, 'journalctl -u nginx -n 50 --no-pager');

    await storage.deleteSnippet('manual-note.md');
    const afterDelete = await storage.listSnippets();
    assert.strictEqual(afterDelete.length, 1);
  });

  await test('9. Ops Utilities: CIDR / Subnet calculator & splitter handles /24, /31, /32, /0', async () => {
    const { utils } = createSandbox();
    const c24 = utils.parseCidr('10.0.1.10/24');
    assert.strictEqual(c24.network, '10.0.1.0');
    assert.strictEqual(c24.broadcast, '10.0.1.255');
    assert.strictEqual(c24.mask, '255.255.255.0');
    assert.strictEqual(c24.firstHost, '10.0.1.1');
    assert.strictEqual(c24.lastHost, '10.0.1.254');
    assert.strictEqual(c24.usableHosts, 254);
    assert.strictEqual(c24.scope, 'Private (RFC 1918)');

    const split = utils.splitCidr(c24, 26);
    assert.strictEqual(split.totalSubnets, 4);
    assert.strictEqual(split.shown[1].cidr, '10.0.1.64/26');

    const c31 = utils.parseCidr('10.0.0.0/31');
    assert.strictEqual(c31.usableHosts, 2);
    const c32 = utils.parseCidr('192.168.1.5/32');
    assert.strictEqual(c32.usableHosts, 1);
    const c0 = utils.parseCidr('0.0.0.0/0');
    assert.strictEqual(c0.mask, '0.0.0.0');
    assert.throws(() => utils.parseCidr('999.0.0.1/24'));
  });

  await test('10. Ops Utilities: Cron 5-field parser computes next 10 runs cleanly', async () => {
    const { utils } = createSandbox();
    const res = utils.parseCron('*/15 9-17 * * 1-5', new Date('2026-12-11T08:00:00'), 10);
    assert.strictEqual(res.nextRuns.length, 10);
    assert.strictEqual(res.nextRuns[0].getHours(), 9);
    assert.strictEqual(res.nextRuns[0].getMinutes(), 0);
    assert.strictEqual(res.nextRuns[1].getMinutes(), 15);
    assert.throws(() => utils.parseCron('*/15 * *'));
  });

  await test('11. Ops Utilities: Strong password generator & 20-item history cap', async () => {
    const { storage, utils } = createSandbox();
    const dir = new MockDirectoryHandle('pwd-ops');
    await storage._mountHandle(dir);

    for (let i = 0; i < 25; i += 1) {
      const p = utils.generateStrongPassword({
        length: 24,
        upper: true,
        lower: true,
        digits: true,
        symbols: true,
        excludeAmbiguous: true
      });
      assert.strictEqual(p.value.length, 24);
      assert.strictEqual(/[0O1lI]/.test(p.value), false);
      assert.ok(p.entropyBits > 100);
      storage.addPasswordHistory(p);
    }
    assert.strictEqual(storage.getPasswordHistory().length, 20);
    storage.clearPasswordHistory();
    assert.strictEqual(storage.getPasswordHistory().length, 0);
  });

  await test('12. Ops Utilities: YAML validator passes valid manifests and catches real syntax errors', async () => {
    const { utils } = createSandbox();
    const ok = utils.validateYaml('apiVersion: v1\nkind: Service\nmetadata:\n  name: web\n  url: https://example.com:8443\n');
    assert.strictEqual(ok.valid, true);
    assert.strictEqual(ok.errors.length, 0);

    const bad = utils.validateYaml('root:\n\ttabKey: 1\n  dup: a\n  dup: b\n  port:8080\n  quote: "unterminated\n');
    assert.strictEqual(bad.valid, false);
    assert.ok(bad.errors.some((e) => e.message.includes('Tab')));
    assert.ok(bad.errors.some((e) => e.message.includes('Duplicate key')));
    assert.ok(bad.errors.some((e) => e.message.includes('Missing space after ":"')));
    assert.ok(bad.errors.some((e) => e.message.includes('Unterminated double-quoted')));
  });

  await test('13. Encrypted Password Vault: AES-GCM host passwords, history migration, lock/unlock & rekey', async () => {
    const { storage } = createSandbox();
    const dir = new MockDirectoryHandle('vault-ops');
    await storage._mountHandle(dir);

    // Pre-existing plaintext passwordHistory should migrate into vault on setup
    storage.addPasswordHistory({ value: 'LegacyGenPwd#1', length: 14, entropyBits: 85 });
    assert.strictEqual(storage.getPasswordHistory().length, 1);

    await storage.setupVault('MasterPass!2026');
    assert.strictEqual(storage.isVaultEnabled(), true);
    assert.strictEqual(storage.isVaultUnlocked(), true);
    assert.strictEqual(storage.getData().passwordHistory.length, 0);
    assert.strictEqual(storage.getPasswordHistory()[0].value, 'LegacyGenPwd#1');

    // saveHost must strip any plaintext password field
    const savedHost = storage.saveHost({
      hostname: 'prod-vault-01',
      ip: '10.0.9.9',
      sshUser: 'root',
      sshPort: 22,
      password: 'SHOULD_NOT_BE_PLAINTEXT'
    });
    assert.strictEqual('password' in savedHost, false);

    await storage.setHostPassword(savedHost.id, 'SuperSecretHostPwd!99');
    assert.strictEqual(storage.getHostPassword(savedHost.id), 'SuperSecretHostPwd!99');

    // Verify raw data.json on disk contains zero plaintext secrets
    const rawDataFile = await (await dir.getFileHandle('data.json')).getFile();
    const rawJson = await rawDataFile.text();
    assert.strictEqual(rawJson.includes('SuperSecretHostPwd!99'), false);
    assert.strictEqual(rawJson.includes('LegacyGenPwd#1'), false);

    // Lock clears memory
    storage.lockVault('manual');
    assert.strictEqual(storage.isVaultUnlocked(), false);
    assert.throws(() => storage.getHostPassword(savedHost.id));
    assert.strictEqual(storage.getPasswordHistory().length, 0);

    // Wrong password fails
    await assert.rejects(() => storage.unlockVault('WrongPassword'));

    // Correct password unlocks
    await storage.unlockVault('MasterPass!2026');
    assert.strictEqual(storage.getHostPassword(savedHost.id), 'SuperSecretHostPwd!99');
    assert.strictEqual(storage.getPasswordHistory()[0].value, 'LegacyGenPwd#1');

    // Rekey / change master password
    await storage.changeVaultPassword('MasterPass!2026', 'RotatedMaster!2027');
    storage.lockVault('manual');
    await assert.rejects(() => storage.unlockVault('MasterPass!2026'));
    await storage.unlockVault('RotatedMaster!2027');
    assert.strictEqual(storage.getHostPassword(savedHost.id), 'SuperSecretHostPwd!99');
    storage.lockVault('manual');
  });

  await test('14. Shell DOM contracts, version sync, and offline CSS theme integrity', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
    const storageSrc = fs.readFileSync(path.join(ROOT, 'js', 'storage.js'), 'utf8');

    const appVerMatch = html.match(/const APP_VERSION = '([^']+)';/);
    const pillVerMatch = html.match(/id="app-version-pill"[^>]*>v([^<]+)</);
    assert.ok(appVerMatch && pillVerMatch, 'Missing version markers in index.html');
    assert.strictEqual(appVerMatch[1], pillVerMatch[1], 'APP_VERSION and #app-version-pill mismatch');
    assert.ok(storageSrc.includes(`'${appVerMatch[1]}'`), 'Fallback appVersion in js/storage.js out of sync');

    const requiredIds = [
      'app-shell', 'sidebar', 'sidebar-nav', 'sidebar-collapse-btn', 'sidebar-toggle-btn',
      'workspace-status-pill', 'workspace-folder-name', 'save-status-pill', 'save-status-text',
      'vault-status-btn', 'theme-toggle-btn', 'theme-toggle-icon', 'theme-toggle-label',
      'connect-workspace-btn', 'reconnect-workspace-btn', 'onboarding-connect-btn',
      'onboarding-reconnect-btn', 'workspace-onboarding', 'module-mount', 'modal-backdrop',
      'modal-dialog', 'modal-title', 'modal-body', 'modal-close-btn', 'toast-container'
    ];
    for (const id of requiredIds) {
      assert.ok(html.includes(`id="${id}"`), `Missing required shell DOM id="${id}" in index.html`);
    }

    // Balanced braces & offline constraint in style.css
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const opens = (strippedCss.match(/\{/g) || []).length;
    const closes = (strippedCss.match(/\}/g) || []).length;
    assert.strictEqual(opens, closes, `Unbalanced CSS braces: {=${opens}, }=${closes}`);
    assert.ok(css.includes(':root[data-theme="light"]'), 'Missing light theme token block');
    assert.ok(css.includes(':root[data-theme="dark"]'), 'Missing dark theme token block');
    assert.strictEqual(/url\(\s*['"]?https?:/i.test(css), false, 'External URL found in style.css');

    // v1.0.7+ shell contracts: centered topbar, opt-in modal backdrop close, syntax & table stripe CSS
    assert.ok(html.includes('class="topbar-center"'), 'Missing .topbar-center container in index.html');
    assert.ok(html.includes('_modalCloseOnBackdrop'), 'Missing _modalCloseOnBackdrop guard in index.html');
    assert.ok(html.includes('src="js/syntax.js"'), 'Missing js/syntax.js script tag in index.html');
    assert.ok(css.includes('.notion-table tbody tr:nth-child(even)'), 'Missing table alternating row rule in style.css');
    assert.ok(css.includes('.syntax-code .tok-keyword'), 'Missing syntax highlighting rules in style.css');

    // v1.0.9+ modular scripts & semantic Light/Dark color tokens
    for (const mod of ['notes-schema.js', 'notes-codec.js', 'notes-islands.js', 'notes-media.js', 'notes-editor.js', 'timeoff.js', 'accounts.js', 'calendar.js']) {
      assert.ok(html.includes(`src="js/${mod}"`), `Missing js/${mod} script tag in index.html`);
    }
    for (const token of ['--note-fg-red', '--note-fg-blue', '--note-bg-yellow', '--note-bg-green', '--notes-sidebar-width', '--topbar-height: 44px', '.view-header-compact', '.note-col-resizer', '.timeoff-kpi-grid', '.sortable-th', '.acc-tag-bar', '.calendar-mini-wrap']) {
      assert.ok(css.includes(token), `Missing ${token} in style.css`);
    }
  });

  await test('15. Markdown Notes: blank spacing lines round-trip, Notepad smart paste, and inline glob/Cron safety', async () => {
    const { notesCodec, kernel } = createSandbox();

    // A) Blank spacing lines (leading, between paragraphs, between bullets, and trailing) round-trip 1:1
    const sourceMd = '# Runbook Title\n\n\nFirst paragraph\n\n\n\nSecond paragraph\n\n- Item A\n\n\n- Item B\n\n';
    const parsed = notesCodec.parseMarkdownToCanonicalHtml(sourceMd);
    assert.strictEqual(parsed.pageTitle, 'Runbook Title');
    const roundTripped = notesCodec.serializeCanonicalHtmlToMarkdown(parsed.pageTitle, parsed.html);
    assert.strictEqual(roundTripped, sourceMd);

    // Also test without page title
    const noTitleMd = '\nFirst line\n\n\nSecond line\n\n';
    const parsedNoTitle = notesCodec.parseMarkdownToCanonicalHtml(noTitleMd);
    assert.strictEqual(parsedNoTitle.pageTitle, '');
    assert.strictEqual(notesCodec.serializeCanonicalHtmlToMarkdown('', parsedNoTitle.html), noTitleMd);

    // B) Notepad CRLF / BOM / NBSP / multi-line clipboard paste splits cleanly and preserves blank lines
    const notepadClip = '\uFEFFServer: prod-web-01\r\nIP:\t10.0.1.10\u00A0\r\n\r\n• Restart nginx\r\n- [x] Verify TLS\r\n```bash\r\nnginx -t\r\n```\r\n';
    const pastedHtml = notesCodec.parsePastedPlainTextToHtml(notepadClip);
    assert.ok(pastedHtml.includes('<p>Server: prod-web-01</p>'));
    assert.ok(pastedHtml.includes('<p>IP:  10.0.1.10 </p>'));
    assert.ok(pastedHtml.includes('<p class="note-spacer"><br></p>'));
    assert.ok(pastedHtml.includes('<ul><li>Restart nginx</li></ul>'));
    assert.ok(pastedHtml.includes('<ul class="note-checklist"><li data-checked="true">Verify TLS</li></ul>'));
    assert.ok(pastedHtml.includes('note-code-island') && pastedHtml.includes('nginx -t'));

    // C) Inline renderer must NOT corrupt Cron asterisks, file globs, or snake_case__identifiers
    const esc = kernel.escapeHtml.bind(kernel);
    const cronHtml = notesCodec.renderInlineHtml('*/15 * * * * /usr/local/bin/db_backup_01.sh', esc);
    assert.strictEqual(cronHtml.includes('<em>'), false, `Cron corrupted into italic: ${cronHtml}`);
    assert.ok(cronHtml.includes('*/15 * * * *'));

    const globHtml = notesCodec.renderInlineHtml('Check /var/log/nginx/*.log and /etc/nginx/*.conf', esc);
    assert.strictEqual(globHtml.includes('<em>'), false, `Glob corrupted into italic: ${globHtml}`);
    assert.ok(globHtml.includes('/*.log') && globHtml.includes('/*.conf'));

    const dunderHtml = notesCodec.renderInlineHtml('env__prod_01 and env__uat_02', esc);
    assert.strictEqual(dunderHtml.includes('<strong>'), false, `Dunder corrupted into bold: ${dunderHtml}`);

    // Real Markdown emphasis still renders properly
    const mdHtml = notesCodec.renderInlineHtml('Run **nginx** in *dry-run* mode (`nginx -t`) and ~~old~~ [Docs](https://example.com)', esc);
    assert.ok(mdHtml.includes('<strong>nginx</strong>'));
    assert.ok(mdHtml.includes('<em>dry-run</em>'));
    assert.ok(mdHtml.includes('<code>nginx -t</code>'));
    assert.ok(mdHtml.includes('<del>old</del>'));
    assert.ok(mdHtml.includes('href="https://example.com"'));
  });

  await test('16. Offline SyntaxHighlighter: lossless text invariant & XSS escaping across all languages', async () => {
    const { syntax } = createSandbox();
    const unescapeHtml = (html) => html
      .replace(/<[^>]+>/g, '')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, '>')
      .replace(/&lt;/g, '<')
      .replace(/&amp;/g, '&');

    const samples = [
      ['bash', '# Check active connections\nsudo ss -tan \'( sport = :80 or sport = :443 )\' | awk \'{print $1}\' | sort | uniq -c 2>&1\ndocker ps --format "{{.Names}}" && curl https://10.0.1.10:8443/health#ok\n<script>alert("xss")</script>'],
      ['powershell', '<# Audit services #>\nGet-Service -Name "nginx*" | Where-Object { $_.Status -eq "Running" -and $true }'],
      ['sql', '-- Slow queries\nSELECT pid, usename, state FROM pg_stat_activity WHERE state != \'idle\' AND query_start < NOW() LIMIT 20;'],
      ['yaml', 'apiVersion: v1\nkind: Service\nmetadata:\n  name: edge-proxy # inline comment\n  enabled: true\n  cidr: 10.0.1.0/24'],
      ['json', '{\n  "host": "10.0.1.24",\n  "port": 5432,\n  "tls": true,\n  "notes": null\n}'],
      ['nginx', 'server {\n  listen 443 ssl;\n  server_name edge.example.com;\n  location /api/ {\n    proxy_pass http://127.0.0.1:8080;\n  }\n}'],
      ['python', '@retry\ndef check_host(ip="10.0.0.1"):\n    """Verify TCP socket"""\n    return True if ip else None'],
      ['dockerfile', 'FROM alpine:3.20 AS base\nWORKDIR /app\nCOPY . .\nRUN apk add --no-cache curl && chmod +x /app/run.sh\nENTRYPOINT ["/app/run.sh"]'],
      ['javascript', 'const port = 8080; // default\nasync function ping(url) { return await fetch(url); }'],
      ['markdown', '---\ntitle: "Test Snippet"\ntags: [bash, ops]\n---\n\n```bash\nsystemctl reload nginx\n```'],
      ['text', 'Plain <unsafe> & "raw" text']
    ];

    for (const [lang, sample] of samples) {
      const html = syntax.highlight(sample, lang);
      assert.strictEqual(html.includes('<script>'), false, `Unescaped <script> in ${lang}`);
      assert.strictEqual(unescapeHtml(html), sample, `Lossless text mismatch for language "${lang}"`);
      if (lang !== 'text') {
        assert.ok(html.includes('class="tok-'), `Expected highlighted tokens for language "${lang}"`);
      }
    }
  });

  await test('17. NotesSchema: XSS sanitization, DOM-clobbering block, SVG guard & normalizeAssetPath precedence', async () => {
    const { notesSchema } = createSandbox();

    const dirtyHtml = `
      <p id="app-shell" class="evil" style="color:black;background:white" contenteditable="false">
        <script>alert(1)</script>
        <svg onload="alert(2)"><circle r="10"/></svg>
        <img src="https://evil.example/pixel.png" onerror="alert(3)">
        <img src="file:///C:/Users/admin/AppData/Local/Temp/onenote.png">
        <a href="javascript:alert(4)">BadLink</a>
        <a href="https://ops.internal/runbook">GoodLink</a>
        <span data-fg="red" style="color:pink">Alert</span>
        <mark data-bg="yellow" onclick="steal()">Note</mark>
      </p>
    `;
    const res = notesSchema.sanitizeHtml(dirtyHtml);
    assert.strictEqual(res.html.includes('<script'), false);
    assert.strictEqual(res.html.includes('<svg'), false);
    assert.strictEqual(res.html.includes('onerror'), false);
    assert.strictEqual(res.html.includes('onclick'), false);
    assert.strictEqual(res.html.includes('javascript:'), false);
    assert.strictEqual(res.html.includes('style='), false);
    assert.strictEqual(res.html.includes('id='), false);
    assert.strictEqual(res.html.includes('contenteditable='), false);
    assert.strictEqual(res.html.includes('evil.example'), false);
    assert.ok(res.html.includes('href="https://ops.internal/runbook"'));
    assert.ok(res.html.includes('<span data-fg="red">Alert</span>'));
    assert.ok(res.html.includes('<mark data-bg="yellow">Note</mark>'));
    assert.ok(res.warnings.length >= 2, 'Expected warnings for remote http(s) and file:// images');

    // SVG detection by MIME and content sniff
    assert.strictEqual(notesSchema.isSvgBlobOrText('image/svg+xml', ''), true);
    assert.strictEqual(notesSchema.isSvgBlobOrText('image/png', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'), true);
    assert.strictEqual(notesSchema.isSvgBlobOrText('image/png', '<?xml version="1.0"?><svg></svg>'), true);
    assert.strictEqual(notesSchema.isSvgBlobOrText('image/webp', 'RIFF....WEBP'), false);

    // normalizeAssetPath precedence: strip leading ./ or ../ only before assets/, reject traversal inside assets/
    assert.strictEqual(notesSchema.normalizeAssetPath('./assets/2026-12/img_1.webp'), 'assets/2026-12/img_1.webp');
    assert.strictEqual(notesSchema.normalizeAssetPath('../../assets/img_1.png'), 'assets/img_1.png');
    assert.strictEqual(notesSchema.normalizeAssetPath('assets/../etc/passwd'), null);
    assert.strictEqual(notesSchema.normalizeAssetPath('blob:https://local/123'), null);
    assert.strictEqual(notesSchema.normalizeAssetPath('data:image/png;base64,AAA'), null);
    assert.strictEqual(notesSchema.normalizeAssetPath('C:\\Users\\a\\img.png'), null);
    assert.strictEqual(notesSchema.normalizeAssetPath('assets/icon.svg'), null);
  });

  await test('18. NotesCodec: semantic HTML-in-Markdown round-trip, guardian/uploading omission & pre-write disk guard', async () => {
    const { notesCodec, notesSchema } = createSandbox();

    const richMd = [
      '# Incident 404',
      '',
      'Status: <span data-fg="red">Critical</span> <mark data-bg="yellow">Action Required</mark> <u>Now</u>',
      '',
      '- [x] Drain edge node',
      '- [ ] Rotate TLS cert',
      '',
      '<figure data-align="left"><img src="assets/2026-12/img_20261228_100000_abcd.webp" alt="Terminal Output" width="520" data-w="1920" data-h="1080"></figure>',
      '',
      '```html',
      '<script>console.log("safe inside fenced code")</script>',
      '```',
      ''
    ].join('\n');

    const parsed = notesCodec.parseMarkdownToCanonicalHtml(richMd);
    assert.strictEqual(parsed.pageTitle, 'Incident 404');
    assert.ok(parsed.html.includes('data-asset-src="assets/2026-12/img_20261228_100000_abcd.webp"'));
    assert.strictEqual(/\ssrc="assets\//.test(parsed.html), false, 'Live DOM must not emit raw src="assets/..."');
    assert.ok(parsed.html.includes('safe inside fenced code'), 'Fenced code block must preserve raw HTML text');

    // Inject synthetic guardian spacer and transient .is-uploading figure; both must be omitted on serialize
    const htmlWithTransients =
      '<p class="note-guardian" data-guardian="true"><br></p>' +
      parsed.html +
      '<figure class="note-island note-image-island is-uploading"><div class="note-img-uploading-box">Saving...</div></figure>';
    const roundTripped = notesCodec.serializeCanonicalHtmlToMarkdown(parsed.pageTitle, htmlWithTransients);
    assert.strictEqual(roundTripped, richMd);

    // Pre-write guard rejects blob:, data:image/, file:// outside fenced code
    assert.throws(() => notesSchema.assertCleanMarkdownForDisk('![x](blob:http://localhost/abc)'), /Blocked unsafe/);
    assert.throws(() => notesSchema.assertCleanMarkdownForDisk('![x](data:image/png;base64,AAAA)'), /Blocked unsafe/);
    assert.throws(() => notesSchema.assertCleanMarkdownForDisk('<img src="file:///C:/temp/a.png">'), /Blocked unsafe/);
    // Literal blob: inside a fenced code tutorial is allowed
    assert.strictEqual(notesSchema.assertCleanMarkdownForDisk('```js\nconst u = "blob:test";\n```\n'), true);
  });

  await test('19. NotesCodec: clipboard intent classifier (Excel table vs Outlook layout vs multi-image vs Notepad)', async () => {
    const { notesCodec, FakeBlob } = createSandbox();

    // Excel puts BOTH HTML table and fallback image/png -> must pick excel-table
    const excelHtml = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table><tr><td>Host</td><td>IP</td></tr><tr><td>web-01</td><td>10.0.1.10</td></tr></table></html>';
    const excelIntent = notesCodec.classifyClipboardIntent({
      html: excelHtml,
      plainText: 'Host\tIP\nweb-01\t10.0.1.10',
      imageFiles: [new FakeBlob(['fallback'], { type: 'image/png' })]
    });
    assert.strictEqual(excelIntent.kind, 'excel-table');
    assert.strictEqual(JSON.stringify(excelIntent.rows), JSON.stringify([['Host', 'IP'], ['web-01', '10.0.1.10']]));

    // Outlook layout table with role="presentation" must NOT become a data table
    const outlookHtml = '<table role="presentation"><tr><td>Hello team</td></tr></table>';
    const outlookIntent = notesCodec.classifyClipboardIntent({ html: outlookHtml, plainText: 'Hello team', imageFiles: [] });
    assert.strictEqual(outlookIntent.kind, 'rich-html');

    // Multi-image Snipping Tool / file copy returns ALL images
    const img1 = new FakeBlob(['img1'], { type: 'image/png' });
    const img2 = new FakeBlob(['img2'], { type: 'image/webp' });
    const multiImgIntent = notesCodec.classifyClipboardIntent({ html: '', plainText: '', imageFiles: [img1, img2] });
    assert.strictEqual(multiImgIntent.kind, 'images');
    assert.strictEqual(multiImgIntent.files.length, 2);

    // Notepad plain text
    const notepadIntent = notesCodec.classifyClipboardIntent({ html: '', plainText: 'line 1\r\n\r\nline 2', imageFiles: [] });
    assert.strictEqual(notepadIntent.kind, 'plain-text');
    assert.strictEqual(notepadIntent.text, 'line 1\n\nline 2');
  });

  await test('20. LocalStorageService: lazy O(1) tree cache, workspaceId UUID, in-place re-auth, ref-counted URLs, SVG block & orphan delete', async () => {
    const { storage, bus, revokedUrls, FakeBlob } = createSandbox();
    const dir = new MockDirectoryHandle('scale-ws');
    await storage._mountHandle(dir);

    // Workspace UUID persists and survives _normalizeData
    const wsId = storage.getWorkspaceId();
    assert.ok(wsId && wsId.length >= 8);
    assert.strictEqual(storage.getSettings().notesImageFormat, 'webp');

    // In-place requestWritePermission does NOT emit workspace:connected
    let remountCount = 0;
    bus.on('workspace:connected', () => { remountCount += 1; });
    dir._permState = 'prompt';
    const permOk = await storage.requestWritePermission();
    assert.strictEqual(permOk, true);
    assert.strictEqual(dir._requestPermCalls, 1);
    assert.strictEqual(remountCount, 0, 'requestWritePermission must never emit workspace:connected');

    // Lazy cache: populate via initial listNotesTree(), then verify O(1) patching without rescanning
    await storage.createFolder('infra/k8s');
    await storage.writeNote('infra/k8s/pods.md', '# Pods\n');
    const initialTree = await storage.listNotesTree();
    assert.ok(initialTree.folders.includes('infra') && initialTree.folders.includes('infra/k8s'));
    assert.ok(initialTree.notes.some((n) => n.path === 'infra/k8s/pods.md' && n.filename === 'infra/k8s/pods.md'));

    // Replace notesHandle.entries() with a trap to prove writeNote/deleteFolder do NOT rescan disk
    let walkCount = 0;
    const origEntries = storage.notesHandle.entries.bind(storage.notesHandle);
    storage.notesHandle.entries = async function* () { walkCount += 1; yield* origEntries(); };
    await storage.writeNote('infra/k8s/pods.md', '# Pods\nUpdated body');
    const cachedTree = await storage.listNotesTree();
    assert.strictEqual(walkCount, 0, 'Cached listNotesTree() must not rescan notes/ on writeNote');
    assert.ok(cachedTree.notes.find((n) => n.path === 'infra/k8s/pods.md').size > 10);

    await storage.deleteFolder('infra');
    const afterDelTree = await storage.listNotesTree();
    assert.strictEqual(afterDelTree.folders.includes('infra'), false);
    assert.strictEqual(afterDelTree.folders.includes('infra/k8s'), false);
    assert.strictEqual(afterDelTree.notes.some((n) => n.path === 'infra/k8s/pods.md'), false);

    // Parallel saveAsset() uniqueness + SVG block + ref-counted ObjectURLs + listAssetsRecursive/deleteAsset
    const [p1, p2, p3] = await Promise.all([
      storage.saveAsset(new FakeBlob(['a'], { type: 'image/webp' })),
      storage.saveAsset(new FakeBlob(['b'], { type: 'image/webp' })),
      storage.saveAsset(new FakeBlob(['c'], { type: 'image/webp' }))
    ]);
    assert.strictEqual(new Set([p1, p2, p3]).size, 3, 'Parallel saveAsset calls must produce unique paths');
    await assert.rejects(() => storage.saveAsset(new FakeBlob(['<svg></svg>'], { type: 'image/svg+xml' })), /SVG images are blocked/);
    await assert.rejects(() => storage.saveAsset(new FakeBlob(['<svg onload=1></svg>'], { type: 'image/png' })), /SVG images are blocked/);

    // Ref-counted ObjectURLs: 2 acquires -> 1 release keeps URL alive -> 2nd release revokes it
    const u1 = await storage.acquireAssetUrl(p1);
    const u2 = await storage.acquireAssetUrl(p1);
    assert.strictEqual(u1, u2);
    storage.releaseAssetUrl(p1);
    assert.strictEqual(revokedUrls.length, 0, 'Must not revoke shared ObjectURL while refCount > 0');
    storage.releaseAssetUrl(p1);
    assert.strictEqual(revokedUrls.length, 1, 'Must revoke ObjectURL once refCount drops to 0');

    const listedAssets = await storage.listAssetsRecursive();
    assert.strictEqual(listedAssets.length, 3);
    await storage.deleteAsset(p2);
    assert.strictEqual(await storage.assetExists(p2), false);
    assert.strictEqual((await storage.listAssetsRecursive()).length, 2);
  });

  await test('21. Notes safety: mid-upload note-switch isolation, failed write preserving _dirty, and fail-closed orphan scan', async () => {
    const { storage, notesMedia, notesModule, kernel, bus, FakeBlob } = createSandbox();
    const dir = new MockDirectoryHandle('safety-ws');
    await storage._mountHandle(dir);
    await storage.writeNote('note-a.md', '# Note A\n');
    await storage.writeNote('note-b.md', '# Note B\n');

    // A) Mid-upload note switch: user starts upload on note-a (session 1), switches to note-b (session 2)
    let activeSession = { filename: 'note-a.md', editSessionId: 1 };
    let hydratedCount = 0;
    const switchNotices = [];
    const origSave = storage.saveAsset.bind(storage);
    storage.saveAsset = async (blob, opts) => {
      // Simulate user switching to note-b mid-upload
      activeSession = { filename: 'note-b.md', editSessionId: 2 };
      return origSave(blob, opts);
    };

    const saved = await notesMedia.ingestImageBlobs([new FakeBlob(['shot'], { type: 'image/png' })], {
      targetFilename: 'note-a.md',
      editSessionId: 1,
      isSameSession: (fn, sid) => activeSession.filename === fn && activeSession.editSessionId === sid,
      insertPlaceholder: () => ({ id: 'ph1' }),
      onHydrate: () => { hydratedCount += 1; },
      onSwitchNotice: (rel) => switchNotices.push(rel),
      onError: (err) => { throw err; },
      storage,
      format: 'png'
    });
    assert.strictEqual(saved.length, 1);
    assert.strictEqual(hydratedCount, 0, 'Must NOT hydrate switched note DOM');
    assert.strictEqual(switchNotices.length, 1, 'Must notify user of saved asset path on note switch');

    // B) Failed writeNote preserves _dirty === true
    const ctx = { storage, kernel, bus, onCleanup() {} };
    notesModule.mount({ querySelector: () => null }, ctx);
    notesModule._activeFilename = 'note-a.md';
    notesModule._dirty = true;
    notesModule._mode = 'raw';
    notesModule._getCurrentMarkdownText = () => '# Unsaved critical edits\n';
    const origWriteNote = storage.writeNote.bind(storage);
    storage.writeNote = async () => { throw Object.assign(new Error('Permission expired'), { name: 'NotAllowedError' }); };
    await notesModule.flushEditorSave();
    assert.strictEqual(notesModule._dirty, true, 'Failed writeNote must keep _dirty === true');
    assert.ok(notesModule._lastSaveError, 'Failed writeNote must record save error for recovery banner');

    // C) Fail-closed scanUnusedAssets aborts when any .md file is unreadable
    storage.writeNote = origWriteNote;
    notesModule._dirty = false;
    const lockedHandle = await storage.notesHandle.getFileHandle('unreadable.md', { create: true });
    lockedHandle._broken = true;
    // Inject into cache via direct read failure (simulate readable metadata but unreadable body)
    const origRead = storage.readNote.bind(storage);
    storage.readNote = async (p) => {
      if (p === 'note-b.md') throw new Error('Disk I/O error');
      return origRead(p);
    };
    await assert.rejects(() => notesModule.scanUnusedAssets(), /fail-closed/i);
  });

  await test('22. v1.1.0 Notes: nested lists, <ol start="N"> split by image, table widths metadata & standalone HTML export', async () => {
    const { notesCodec, notesModule } = createSandbox();

    // A) 3-level nested bulleted list + numbered list split around image + table width metadata
    const md = [
      '# Deployment Guide',
      '',
      '- Parent A',
      '  - Child A1',
      '    - Grandchild A1a',
      '  - Child A2',
      '- Parent B',
      '',
      '1. Drain node',
      '',
      '![Step Screenshot](assets/2026-12/img_20261229_010000_ab12.webp)',
      '',
      '2. Verify health',
      '3. Re-enable ingress',
      '',
      '<!-- table-widths: 180,260; table-w: 480 -->',
      '| Service | Status |',
      '| --- | --- |',
      '| nginx | OK |',
      ''
    ].join('\n');

    const parsed = notesCodec.parseMarkdownToCanonicalHtml(md);
    assert.ok(parsed.html.includes('<ul><li>Parent A<ul><li>Child A1<ul><li>Grandchild A1a</li></ul></li><li>Child A2</li></ul></li><li>Parent B</li></ul>'), `Nested UL failed: ${parsed.html}`);
    assert.ok(parsed.html.includes('<ol start="2"><li>Verify health</li><li>Re-enable ingress</li></ol>'), `Split OL start="2" failed: ${parsed.html}`);
    assert.ok(parsed.html.includes('data-col-widths="180,260"') && parsed.html.includes('data-table-width="480"'), `Table widths attrs missing: ${parsed.html}`);

    const roundTripped = notesCodec.serializeCanonicalHtmlToMarkdown(parsed.pageTitle, parsed.html);
    assert.strictEqual(roundTripped, md);

    // B) Standalone HTML export embeds Base64 image, syntax highlighting & table widths
    const exportedHtml = await notesModule.buildStandaloneHtml('Deployment Guide', md + '\n```bash\nsystemctl restart nginx\n```\n', {
      filename: 'deploy.md',
      theme: 'light',
      resolveAssetDataUrl: async () => 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4'
    });
    assert.ok(exportedHtml.startsWith('<!DOCTYPE html>'));
    assert.ok(exportedHtml.includes('src="data:image/webp;base64,UklGRh4AAABXRUJQVlA4"'), 'Exported HTML must embed Base64 image');
    assert.ok(exportedHtml.includes('<colgroup><col style="width:180px"><col style="width:260px"></colgroup>'), 'Exported HTML must preserve column widths');
    assert.ok(exportedHtml.includes('tok-keyword'), 'Exported HTML must include syntax highlighting');
    assert.ok(exportedHtml.includes('<ol start="2">'), 'Exported HTML must preserve numbered list start');
  });

  await test('23. Timeoff Record: OT Earn <8h auto -1h meal rule, >=8h 0h meal, overnight shift, Spend balance & storage CRUD', async () => {
    const { storage, timeoffCalc } = createSandbox();

    // Formula verification: < 8h => -1h meal; >= 8h => 0h meal; overnight handled cleanly
    const shortShift = timeoffCalc.computeDurationHours('09:00', '15:00');
    assert.strictEqual(shortShift.rawHours, 6);
    assert.strictEqual(shortShift.overnight, false);
    assert.strictEqual(timeoffCalc.defaultEarnMealHours(shortShift.rawHours), 1);
    assert.strictEqual(timeoffCalc.computeNetHours(shortShift.rawHours, 1), 5);

    const exactEight = timeoffCalc.computeDurationHours('09:00', '17:00');
    assert.strictEqual(exactEight.rawHours, 8);
    assert.strictEqual(timeoffCalc.defaultEarnMealHours(exactEight.rawHours), 0);
    assert.strictEqual(timeoffCalc.computeNetHours(exactEight.rawHours, 0), 8);

    const longShift = timeoffCalc.computeDurationHours('09:00', '18:00');
    assert.strictEqual(longShift.rawHours, 9);
    assert.strictEqual(timeoffCalc.defaultEarnMealHours(longShift.rawHours), 0);
    assert.strictEqual(timeoffCalc.computeNetHours(longShift.rawHours, 0), 9);

    const nightShift = timeoffCalc.computeDurationHours('22:00', '03:00');
    assert.strictEqual(nightShift.rawHours, 5);
    assert.strictEqual(nightShift.overnight, true);
    assert.strictEqual(timeoffCalc.defaultEarnMealHours(nightShift.rawHours), 1);
    assert.strictEqual(timeoffCalc.computeNetHours(nightShift.rawHours, 0.5), 4.5);

    // Storage persistence + backward-compatible normalization + balance summary
    const root = new MockDirectoryHandle('timeoff-ws');
    await storage._mountHandle(root);
    const r1 = storage.saveTimeoffRecord({ date: '2026-12-20', type: 'earn', startTime: '09:00', endTime: '15:00', rawHours: 6, mealHours: 1, netHours: 5, notes: 'Weekend patching', customTag: 'keep-me' });
    const r2 = storage.saveTimeoffRecord({ date: '2026-12-22', type: 'earn', startTime: '09:00', endTime: '18:00', rawHours: 9, mealHours: 0, netHours: 9, notes: 'DC migration' });
    const r3 = storage.saveTimeoffRecord({ date: '2026-12-24', type: 'spend', rawHours: 4, mealHours: 0, netHours: 4, notes: 'Half day off' });

    const sum = timeoffCalc.summarizeRecords(storage.getTimeoffRecords());
    assert.strictEqual(sum.totalEarned, 14);
    assert.strictEqual(sum.totalSpent, 4);
    assert.strictEqual(sum.balance, 10);
    assert.strictEqual(sum.balanceDays, 1.25);

    // Unknown field preservation on normalize
    const norm = storage._normalizeData(storage.getData());
    const found = norm.timeoff.find((x) => x.id === r1.id);
    assert.strictEqual(found.customTag, 'keep-me');

    storage.deleteTimeoffRecord(r3.id);
    assert.strictEqual(storage.getTimeoffRecords().length, 2);
    assert.strictEqual(timeoffCalc.summarizeRecords(storage.getTimeoffRecords()).balance, 14);
  });

  await test('24. IT Inventory sorting: IPv4 numeric order, SSH port numeric, empty expiry last & natural hostname sort', async () => {
    const { inventoryUtils } = createSandbox();

    const hosts = [
      { hostname: 'web-10', ip: '10.0.1.10', sshPort: 2222, expiryDate: '', tags: ['edge'] },
      { hostname: 'web-2', ip: '10.0.1.2', sshPort: 22, expiryDate: '2027-01-15', tags: ['app'] },
      { hostname: 'web-1', ip: '10.0.1.100', sshPort: 443, expiryDate: '2026-06-01', tags: [] }
    ];

    const byIpAsc = hosts.slice().sort((a, b) => inventoryUtils.compareHosts(a, b, 'ip', 'asc'));
    assert.deepStrictEqual(byIpAsc.map((h) => h.ip), ['10.0.1.2', '10.0.1.10', '10.0.1.100']);

    const byIpDesc = hosts.slice().sort((a, b) => inventoryUtils.compareHosts(a, b, 'ip', 'desc'));
    assert.deepStrictEqual(byIpDesc.map((h) => h.ip), ['10.0.1.100', '10.0.1.10', '10.0.1.2']);

    const byHostAsc = hosts.slice().sort((a, b) => inventoryUtils.compareHosts(a, b, 'hostname', 'asc'));
    assert.deepStrictEqual(byHostAsc.map((h) => h.hostname), ['web-1', 'web-2', 'web-10']);

    const byPortAsc = hosts.slice().sort((a, b) => inventoryUtils.compareHosts(a, b, 'sshPort', 'asc'));
    assert.deepStrictEqual(byPortAsc.map((h) => h.sshPort), [22, 443, 2222]);

    const byExpAsc = hosts.slice().sort((a, b) => inventoryUtils.compareHosts(a, b, 'expiryDate', 'asc'));
    assert.deepStrictEqual(byExpAsc.map((h) => h.expiryDate), ['2026-06-01', '2027-01-15', '']);
  });

  await test('25. Account Management: Vault AES-GCM encrypted password storage, zero plaintext in data.json, rekey & #tags', async () => {
    const { storage, accountsUtils } = createSandbox();
    const root = new MockDirectoryHandle('accounts-ws');
    await storage._mountHandle(root);

    // Save account with attempted plaintext password — must be stripped from data.json!
    const acc = storage.saveAccount({
      service: 'AWS Prod Console',
      username: 'ops-admin@corp.local',
      url: 'https://console.aws.amazon.com',
      tags: ['prod', 'cloud'],
      password: 'LEAKED_IF_STORED_PLAINTEXT',
      notes: 'MFA hardware key'
    });
    assert.strictEqual('password' in acc, false, 'Plaintext password must never exist on account record');
    assert.deepStrictEqual(Array.from(acc.tags), ['prod', 'cloud']);

    // Encrypt password into Vault
    await storage.setupVault('VaultMaster#2026');
    await storage.setAccountPassword(acc.id, 'UltraSecretAcctPwd!88');
    await storage.flushSave('accounts-test');

    const dataFile = await root.getFileHandle('data.json');
    const rawDisk = await (await dataFile.getFile()).text();
    assert.strictEqual(rawDisk.includes('LEAKED_IF_STORED_PLAINTEXT'), false, 'Plaintext must never touch disk');
    assert.strictEqual(rawDisk.includes('UltraSecretAcctPwd!88'), false, 'Encrypted account password must not appear in plaintext on disk');

    // Lock, reject read, unlock, verify decryption & rekey survival
    storage.lockVault('manual');
    assert.throws(() => storage.getAccountPassword(acc.id), /Vault is locked/);
    await storage.unlockVault('VaultMaster#2026');
    assert.strictEqual(storage.getAccountPassword(acc.id), 'UltraSecretAcctPwd!88');

    await storage.changeVaultPassword('VaultMaster#2026', 'RotatedVault#2027');
    storage.lockVault('manual');
    await storage.unlockVault('RotatedVault#2027');
    assert.strictEqual(storage.getAccountPassword(acc.id), 'UltraSecretAcctPwd!88');

    // Safe URL validator blocks javascript:
    assert.strictEqual(accountsUtils.safeHttpUrl('javascript:alert(1)'), null);
    assert.strictEqual(accountsUtils.safeHttpUrl('https://portal.example.com'), 'https://portal.example.com/');

    storage.deleteAccount(acc.id);
    assert.strictEqual(storage.getAccounts().length, 0);
    storage.lockVault('manual');
  });

  await test('26. Calendar: built-in 2025-2027 HK 1823 holidays, RFC-5545 .ics parser (folded lines/multi-day) & storage dedup', async () => {
    const { storage, calendarUtils } = createSandbox();
    const root = new MockDirectoryHandle('calendar-ws');
    await storage._mountHandle(root);

    // Built-in official HK 1823 holidays: 17 per year x 3 years = 51
    assert.strictEqual(calendarUtils.HK_PUBLIC_HOLIDAYS_2025_2027.length, 51);
    assert.ok(calendarUtils.HK_PUBLIC_HOLIDAYS_2025_2027.some((h) => h.date === '2026-02-17' && h.title === '農曆年初一'));
    assert.ok(calendarUtils.HK_PUBLIC_HOLIDAYS_2025_2027.some((h) => h.date === '2026-12-25' && h.title === '聖誕節'));
    assert.ok(calendarUtils.HK_PUBLIC_HOLIDAYS_2025_2027.some((h) => h.date === '2027-07-01' && h.title.includes('成立紀念日')));

    // RFC-5545 .ics parser with folded lines, escaped commas, VALUE=DATE multi-day span, and UTC timestamp
    const sampleIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//1823.gov.hk//HK Holidays//ZH',
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20280101',
      'DTEND;VALUE=DATE:20280102',
      'SUMMARY:一月一日\\, 新年',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART;VALUE=DATE:20280126',
      'DTEND;VALUE=DATE:20280128',
      'SUMMARY:農曆新年',
      ' 假期 (2日)',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'DTSTART:20280501T010000Z',
      'SUMMARY:Maintenance Window',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    const parsed = calendarUtils.parseIcsText(sampleIcs, 'tc-2028');
    assert.strictEqual(parsed.length, 4);
    assert.strictEqual(parsed[0].date, '2028-01-01');
    assert.strictEqual(parsed[0].title, '一月一日, 新年');
    assert.strictEqual(parsed[1].date, '2028-01-26');
    assert.strictEqual(parsed[1].title, '農曆新年假期 (2日)');
    assert.strictEqual(parsed[2].date, '2028-01-27');
    assert.strictEqual(parsed[3].date, '2028-05-01');

    // Persist & dedup via storage
    const r1 = storage.saveImportedCalendarEvents(parsed, { replaceSource: 'tc-2028' });
    assert.strictEqual(r1.added, 4);
    assert.strictEqual(r1.total, 4);
    const r2 = storage.saveImportedCalendarEvents(parsed, { replaceSource: 'tc-2028' });
    assert.strictEqual(r2.total, 4, 'Re-importing same source must replace cleanly without duplicating');

    // Month grid always yields 42 cells (6x7)
    const dec2026 = calendarUtils.getMonthGridCells(2026, 11);
    assert.strictEqual(dec2026.length, 42);
    assert.strictEqual(dec2026.filter((c) => c.inMonth).length, 31);
  });

  console.log(`\nAll ${passed} smoke tests passed.`);
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
