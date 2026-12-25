// Un perfil programado en la app instalada: mismo arbol que deja el instalador y una
// CLI falsa. Usa pwsh, que no puede mostrar la notificacion de Windows PowerShell.
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, cpSync, existsSync, realpathSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { it, after } from 'node:test';
import assert from 'node:assert/strict';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'optihelx-installed-')));
after(() => rmSync(root, { recursive: true, force: true }));

it('el instalador incluye la CLI que usan las tareas programadas', () => {
  const { resources } = JSON.parse(readFileSync(join(repo, 'src-tauri', 'tauri.conf.json'), 'utf-8')).bundle;
  assert.ok(resources.includes('../server/cli.js'));
});

const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
// Los argumentos son los que la 1.6.0 dejo escritos en el Programador de tareas.
it('la tarea corre con el node incluido y deja el historial donde lo lee la app', { skip: !hasPwsh }, () => {
  const app = join(root, 'app', '_up_');
  const appData = join(root, 'AppData');
  for (const dir of ['scripts', 'server', join('resources', 'node')]) mkdirSync(join(app, dir), { recursive: true });
  mkdirSync(appData);
  cpSync(join(repo, 'scripts'), join(app, 'scripts'), { recursive: true });
  copyFileSync(process.execPath, join(app, 'resources', 'node', 'node.exe'));
  writeFileSync(join(app, 'server', 'cli.js'), `require('fs').writeFileSync(${JSON.stringify(join(root, 'ran.json'))}, JSON.stringify({ args: process.argv.slice(2), node: process.execPath, data: process.env.OPTIHELX_DATA_DIR })); require('fs').writeSync(2, 'avance '.repeat(40000));`);

  const { OPTIHELX_DATA_DIR: _a, OPTIMIZADOR_DATA_DIR: _b, ...env } = process.env;
  const run = spawnSync('pwsh', ['-ep', 'Bypass', '-nop', '-w', 'Hidden', '-File', join(app, 'scripts', 'Run-Scheduled.ps1'), '-Profile', 'work', '-Port', '3001', '-Force'], { env: { ...env, APPDATA: appData }, encoding: 'utf-8', timeout: 30000 });
  assert.equal(run.status, 0, run.stderr + run.stdout);

  const ran = JSON.parse(readFileSync(join(root, 'ran.json'), 'utf-8'));
  assert.deepEqual(ran.args, ['profile', 'work', '--json']);
  assert.equal(ran.node, join(app, 'resources', 'node', 'node.exe'));
  assert.equal(ran.data, join(appData, 'optihelx'));
  const [entry] = readFileSync(join(appData, 'optihelx', 'reports', 'scheduled-automation.jsonl'), 'utf-8').trim().split(/\r?\n/).map((l) => JSON.parse(l.replace(/^\uFEFF/, '')));
  assert.equal(entry.success, true);
});

it('el escaneo programado corre con la app cerrada, y dice por que fallo', { skip: !hasPwsh }, () => {
  const app = join(root, 'scan', '_up_');
  const appData = join(root, 'ScanData');
  for (const dir of ['server', join('resources', 'node')]) mkdirSync(join(app, dir), { recursive: true });
  mkdirSync(appData);
  cpSync(join(repo, 'scripts'), join(app, 'scripts'), { recursive: true });
  copyFileSync(process.execPath, join(app, 'resources', 'node', 'node.exe'));
  // Sin ventana: lo que diria queda en un archivo.
  const said = join(root, 'said.txt');
  const script = join(app, 'scripts', 'Notify.ps1');
  const text = readFileSync(script, 'utf-8');
  const quiet = text.replace(/\[System\.Windows\.Forms\.MessageBox\]::Show\(\$text, \$title\) \| Out-Null/, `Set-Content -LiteralPath $env:OHX_SAID -Value $text -Encoding UTF8`);
  assert.notEqual(quiet, text);
  writeFileSync(script, quiet);
  const { OPTIHELX_DATA_DIR: _a, OPTIMIZADOR_DATA_DIR: _b, ...env } = process.env;
  const scan = (cli) => {
    rmSync(said, { force: true });
    writeFileSync(join(app, 'server', 'cli.js'), cli);
    const run = spawnSync('pwsh', ['-ep', 'Bypass', '-nop', '-w', 'Hidden', '-File', script, '-Module', 'privacy', '-Port', '59999'], { env: { ...env, APPDATA: appData, OHX_SAID: said }, encoding: 'utf-8', timeout: 30000 });
    return { code: run.status, said: existsSync(said) ? readFileSync(said, 'utf-8') : run.stderr + run.stdout };
  };
  const ok = scan(`if (process.argv.slice(2).join(' ') !== 'scan privacy --json' || !process.env.OPTIHELX_DATA_DIR) process.exit(9); console.log(JSON.stringify({ lastScan: 'x', total: 16, hardened: 3 }));`);
  assert.equal(ok.code, 0, ok.said);
  assert.match(ok.said, /total: 16\s+hardened: 3/);
  const failed = scan("console.error('Error: sin permiso'); process.exit(1);");
  assert.equal(failed.code, 1);
  assert.match(failed.said, /sin permiso/);
});
