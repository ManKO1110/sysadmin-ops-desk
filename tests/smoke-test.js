'use strict';

/**
 * Zero-dependency regression smoke test suite for SysAdmin Ops Desk.
 * Run with: node tests/smoke-test.js
 */

const assert = require('assert');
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
    version: '1.0.2',
    uid(prefix) { return `${prefix}_test_${uidSeq++}`; },
    toast(msg, type) { toasts.push({ msg, type }); },
    setStorageService(svc) { this.storage = svc; }
  };

  const sandbox = {
    window: {},
    Blob: FakeBlob,
    URL: {
      createObjectURL: () => `blob:mock-${++urlSeq}`,
      revokeObjectURL: (u) => revokedUrls.push(u)
    },
    console,
    setTimeout,
    clearTimeout,
    Date
  };
  sandbox.window = sandbox;
  sandbox.window.EventBus = bus;
  sandbox.window.AppKernel = kernel;
  sandbox.window.showDirectoryPicker = async () => new MockDirectoryHandle('picked');

  const storageCode = fs.readFileSync(path.join(ROOT, 'js', 'storage.js'), 'utf8');
  vm.runInNewContext(storageCode, sandbox, { filename: 'js/storage.js' });

  return {
    storage: sandbox.window.StorageService,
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

    const parsedManual = list.find((s) => s.filename === 'manual-note.md');
    assert.ok(parsedManual);
    assert.strictEqual(parsedManual.title, 'manual-note');
    assert.strictEqual(parsedManual.code, 'journalctl -u nginx -n 50 --no-pager');

    await storage.deleteSnippet('manual-note.md');
    const afterDelete = await storage.listSnippets();
    assert.strictEqual(afterDelete.length, 1);
  });

  console.log(`\nAll ${passed} smoke tests passed.`);
}

runTests().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
