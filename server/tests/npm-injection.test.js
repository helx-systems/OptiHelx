import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

// Un npm falso va primero en el PATH: nunca se toca el npm real. Registra los
// argumentos que recibe. El centinela de cada payload es un archivo "pwned*".
const root = mkdtempSync(join(tmpdir(), 'npm-injection-'));
const calls = join(root, 'calls.jsonl');
const original = { path: process.env.PATH, cwd: process.cwd() };
let updates;

const readCalls = () => (existsSync(calls)
  ? readFileSync(calls, 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
  : []);

const update = (packages) => updates.runUpdatesActionNative({
  PACKAGES: packages, _MOCK_ACTIVE_PROCESSES: [],
});

describe('updates: npm sin shell', () => {
  before(async () => {
    const bin = join(root, 'node_modules', 'npm', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'npm-cli.js'), `
      const args = process.argv.slice(2);
      require('fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
      if (args[0] === 'outdated') {
        console.log(JSON.stringify({ '@scope/name': { current: '1.0.0', latest: '2.0.0' } }));
        process.exit(1);
      }
    `);
    writeFileSync(join(root, 'npm.cmd'), '@node "%~dp0node_modules\\npm\\bin\\npm-cli.js" %*\r\n');
    process.env.OPTIMIZADOR_DATA_DIR = root;
    updates = await import('../lib/updates.js');
    const system32 = join(process.env.WINDIR, 'System32');
    process.env.PATH = [root, dirname(process.execPath), system32].join(';');
    process.chdir(root);
  });

  after(() => {
    process.env.PATH = original.path;
    process.chdir(original.cwd);
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    for (const f of readdirSync(root).filter((n) => n === 'calls.jsonl' || n.startsWith('pwned'))) rmSync(join(root, f));
  });

  const payloads = [
    'x&echo.>pwned1',
    'x|echo.>pwned2',
    'x>pwned3',
    'x^>pwned4',
    '%ComSpec%',
    'x"&echo.>pwned5&"',
    'x\necho.>pwned6',
    'x&&echo.>pwned7',
    '-g',
    '--prefix=pwned8',
    '@scope/..',
  ];

  for (const payload of payloads) {
    it(`rechaza ${JSON.stringify(payload)} sin ejecutar nada`, async () => {
      const res = await update(`npm:${payload}`);
      assert.deepEqual(readdirSync(root).filter((f) => f.startsWith('pwned')), []);
      assert.deepEqual(readCalls(), []);
      assert.equal(res.ok, false);
      assert.equal(res.results[0].status, 'failed');
    });
  }

  it('actualiza nombres validos, con y sin scope, como un unico argumento', async () => {
    const names = ['typescript', '@scope/name', '@angular/cli', 'lodash.merge', 'JSONStream', 'node_modules-x'];
    const res = await update(names.map((n) => `npm:${n}`).join(','));
    assert.equal(res.ok, true);
    assert.deepEqual(readCalls(), names.map((n) => ['update', '-g', n]));
  });

  it('lista los paquetes desactualizados aunque npm salga con codigo 1', async () => {
    const res = await updates.checkNpmUpdates();
    assert.equal(res.error, false);
    assert.deepEqual(res.items.map((i) => i.id), ['npm:@scope/name']);
    assert.deepEqual(readCalls(), [['outdated', '-g', '--json']]);
  });

  it('informa un error, no "todo actualizado", si no encuentra npm-cli.js', async () => {
    const path = process.env.PATH;
    const shim = join(root, 'shim');
    mkdirSync(shim, { recursive: true });
    writeFileSync(join(shim, 'npm.cmd'), '@exit /b 0\r\n');
    process.env.PATH = [shim, join(process.env.WINDIR, 'System32')].join(';');
    try {
      const res = await updates.checkNpmUpdates();
      assert.equal(res.error, true);
    } finally {
      process.env.PATH = path;
    }
  });
});
