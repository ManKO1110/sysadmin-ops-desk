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

  class FakeBlob {
    constructor(parts, opts = {}) {
      this._mockBytes = parts.join('');
      this.type = opts.type || 'image/png';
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
    version: '1.0.8',
    uid(prefix) { return `${prefix}_test_${uidSeq++}`; },
    toast(msg, type) { toasts.push({ msg, type }); },
    setStorageService(svc) { this.storage = svc; },
    registerModule() {},
    escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }
  };

  const sandbox = {
    window: {},
    document: { addEventListener() {}, removeEventListener() {} },
    Blob: FakeBlob,
    crypto: nodeCrypto.webcrypto,
    URL: {
      createObjectURL: () => `blob:mock-${++urlSeq}`,
      revokeObjectURL: (u) => revokedUrls.push(u)
    },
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

  const storageCode = fs.readFileSync(path.join(ROOT, 'js', 'storage.js'), 'utf8');
  vm.runInNewContext(storageCode, sandbox, { filename: 'js/storage.js' });
  const syntaxCode = fs.readFileSync(path.join(ROOT, 'js', 'syntax.js'), 'utf8');
  vm.runInNewContext(syntaxCode, sandbox, { filename: 'js/syntax.js' });
  const notesCode = fs.readFileSync(path.join(ROOT, 'js', 'notes.js'), 'utf8');
  vm.runInNewContext(notesCode, sandbox, { filename: 'js/notes.js' });
  const utilCode = fs.readFileSync(path.join(ROOT, 'js', 'utilities.js'), 'utf8');
  vm.runInNewContext(utilCode, sandbox, { filename: 'js/utilities.js' });

  return {
    storage: sandbox.window.StorageService,
    syntax: sandbox.window.SyntaxHighlighter,
    notesMd: sandbox.window.NotesMarkdown,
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

  await test('7. Asset save uses POSIX relative paths and ObjectURL cleanup revokes all URLs', async () => {
    const { storage, revokedUrls, FakeBlob } = createSandbox();
    const dir = new MockDirectoryHandle('assets-ops');
    await storage._mountHandle(dir);

    const rel = await storage.saveAsset(new FakeBlob(['pngdata'], { type: 'image/png' }));
    assert.ok(/^assets\/img_\d{8}_\d{6}\.png$/.test(rel), `Unexpected path: ${rel}`);
    const url = await storage.resolveAssetUrl(rel);
    assert.ok(url && url.startsWith('blob:'));
    storage.revokeAssetUrls();
    assert.strictEqual(revokedUrls.length, 1);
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
  });

  await test('15. Markdown Notes: blank spacing lines round-trip, Notepad smart paste, and inline glob/Cron safety', async () => {
    const { notesMd, kernel } = createSandbox();

    // A) Blank spacing lines (leading, between paragraphs, between bullets, and trailing) round-trip 1:1
    const docBlocks = [
      { id: 'b0', type: 'paragraph', text: '' },
      { id: 'b1', type: 'paragraph', text: 'First paragraph' },
      { id: 'b2', type: 'paragraph', text: '' },
      { id: 'b3', type: 'paragraph', text: '' },
      { id: 'b4', type: 'paragraph', text: 'Second paragraph' },
      { id: 'b5', type: 'bullet', text: 'Item A' },
      { id: 'b6', type: 'paragraph', text: '' },
      { id: 'b7', type: 'bullet', text: 'Item B' },
      { id: 'b8', type: 'paragraph', text: '' }
    ];
    const serialized = notesMd.serializeDocumentToMarkdown('Runbook Title', docBlocks);
    const reparsed = notesMd.parseMarkdownToDocument(serialized);
    assert.strictEqual(reparsed.pageTitle, 'Runbook Title');
    assert.strictEqual(
      JSON.stringify(reparsed.blocks.map((b) => ({ type: b.type, text: b.text }))),
      JSON.stringify(docBlocks.map((b) => ({ type: b.type, text: b.text })))
    );

    // Also test without page title
    const serializedNoTitle = notesMd.serializeDocumentToMarkdown('', docBlocks);
    const reparsedNoTitle = notesMd.parseMarkdownToDocument(serializedNoTitle);
    assert.strictEqual(reparsedNoTitle.pageTitle, '');
    assert.strictEqual(
      JSON.stringify(reparsedNoTitle.blocks.map((b) => ({ type: b.type, text: b.text }))),
      JSON.stringify(docBlocks.map((b) => ({ type: b.type, text: b.text })))
    );

    // B) Notepad CRLF / BOM / NBSP / multi-line clipboard paste splits cleanly and preserves blank lines
    const notepadClip = '\uFEFFServer: prod-web-01\r\nIP:\t10.0.1.10\u00A0\r\n\r\n• Restart nginx\r\n- [x] Verify TLS\r\n```bash\r\nnginx -t\r\n```\r\n';
    const pastedBlocks = notesMd.parsePastedTextToBlocks(notepadClip);
    assert.strictEqual(
      JSON.stringify(pastedBlocks.map((b) => ({ type: b.type, text: b.text, code: b.code, checked: b.checked }))),
      JSON.stringify([
        { type: 'paragraph', text: 'Server: prod-web-01' },
        { type: 'paragraph', text: 'IP:  10.0.1.10 ' },
        { type: 'paragraph', text: '' },
        { type: 'bullet', text: 'Restart nginx' },
        { type: 'todo', text: 'Verify TLS', checked: true },
        { type: 'code', code: 'nginx -t' }
      ])
    );

    // C) Inline renderer must NOT corrupt Cron asterisks, file globs, or snake_case__identifiers
    const esc = kernel.escapeHtml.bind(kernel);
    const cronHtml = notesMd.renderInlineHtml('*/15 * * * * /usr/local/bin/db_backup_01.sh', esc);
    assert.strictEqual(cronHtml.includes('<em>'), false, `Cron corrupted into italic: ${cronHtml}`);
    assert.ok(cronHtml.includes('*/15 * * * *'));

    const globHtml = notesMd.renderInlineHtml('Check /var/log/nginx/*.log and /etc/nginx/*.conf', esc);
    assert.strictEqual(globHtml.includes('<em>'), false, `Glob corrupted into italic: ${globHtml}`);
    assert.ok(globHtml.includes('/*.log') && globHtml.includes('/*.conf'));

    const dunderHtml = notesMd.renderInlineHtml('env__prod_01 and env__uat_02', esc);
    assert.strictEqual(dunderHtml.includes('<strong>'), false, `Dunder corrupted into bold: ${dunderHtml}`);

    // Real Markdown emphasis still renders properly
    const mdHtml = notesMd.renderInlineHtml('Run **nginx** in *dry-run* mode (`nginx -t`) and ~~old~~ [Docs](https://example.com)', esc);
    assert.ok(mdHtml.includes('<strong>nginx</strong>'));
    assert.ok(mdHtml.includes('<em>dry-run</em>'));
    assert.ok(mdHtml.includes('<code class="inline-code">nginx -t</code>'));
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

  console.log(`\nAll ${passed} smoke tests passed.`);
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
