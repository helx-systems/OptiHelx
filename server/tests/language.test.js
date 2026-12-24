import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const dataDir = mkdtempSync(join(tmpdir(), 'optihelx-lang-'));
process.env.OPTIHELX_DATA_DIR = dataDir;
process.env.CLI_MODE = 'true';
const { language } = await import('../../locales/i18n.js');
const { app } = await import('../server.js');
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const api = `http://127.0.0.1:${server.address().port}/api`;
after(() => { server.closeAllConnections(); server.close(); rmSync(dataDir, { recursive: true, force: true }); });

const open = (accept) => fetch(`${api}/health`, { headers: accept ? { 'Accept-Language': accept } : {} });
const choose = (lang) => fetch(`${api}/language`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language: lang }) });
const file = join(dataDir, 'language.json');
const saved = () => JSON.parse(readFileSync(file, 'utf-8'));
const connect = async (lang) => { const stop = new AbortController(); await fetch(`${api}/jobs/events?language=${lang}`, { signal: stop.signal }); stop.abort(); };

describe('idioma del servidor', () => {
  it('ningun modulo traduce al cargarse: se quedaria en el idioma del arranque', () => {
    const code = `import { readdirSync } from 'node:fs'; import { setLanguage } from '../locales/i18n.js';
      const early = []; setLanguage('en', new Proxy({}, { get: (_, key) => { early.push(key); } }));
      for (const f of readdirSync('lib')) await import('./lib/' + f);
      console.log(JSON.stringify(early));`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: join(import.meta.dirname, '..'), encoding: 'utf-8' });
    assert.equal(run.stdout.trim(), '[]', run.stderr);
  });

  it('antes de que la pantalla se conecte, usa el idioma de Windows sin guardarlo', async () => {
    await open();
    assert.equal(language(), 'es');
    await open('en-US,en;q=0.9');
    assert.equal(language(), 'en');
    assert.equal(existsSync(file), false);
  });

  it('manda el idioma de la pantalla, y queda para las tareas programadas', async () => {
    await connect('pt');
    await open('en-US');
    assert.equal(language(), 'pt');
    assert.equal(saved().language, 'pt');
    writeFileSync(file, '{"langu'); // danado: al reiniciar la app, la pantalla lo vuelve a decir
    await connect('es');
    assert.equal(saved().language, 'es');
    await connect('xx');
    assert.equal(language(), 'es');
  });

  it('si no se puede guardar, la app sigue y cambiarlo a mano avisa', async () => {
    rmSync(file);
    mkdirSync(file); // una carpeta con ese nombre: escribir falla
    await connect('en');
    assert.equal(language(), 'en');
    assert.equal((await open('en-US')).status, 200);
    assert.equal((await choose('pt')).status, 500);
    assert.equal(language(), 'en');
    rmSync(file, { recursive: true });
  });

  it('los textos del servidor salen en el idioma elegido, sin reiniciar', async () => {
    const { PROFILES } = await import('../lib/profiles.js');
    const missing = async () => (await (await fetch(`${api}/reports/cleanup/2020-01-01`)).json()).error;
    await choose('en');
    assert.equal(await missing(), 'There is no report for that date');
    assert.match(PROFILES[0].name, /profile$/);
    assert.match(await (await fetch(`${api}/close-question`)).text(), /Close anyway\?$/);
    await choose('es');
    assert.equal(await missing(), 'No existe reporte para esa fecha');
    assert.match(PROFILES[0].name, /^Perfil/);
  });

  it('los avisos de las tareas programadas usan el idioma guardado', { skip: process.platform !== 'win32' }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'optihelx-ps-'));
    try {
      cpSync(join(import.meta.dirname, '../../locales'), join(root, 'locales'), { recursive: true });
      mkdirSync(join(root, 'scripts'));
      cpSync(join(import.meta.dirname, '../../scripts/Language.ps1'), join(root, 'scripts/Language.ps1'));
      const file = join(root, 'try.ps1');
      writeFileSync(file, "\uFEFF. (Join-Path $PSScriptRoot 'scripts\\Language.ps1')\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\nT 'Código de salida {code}' @{ code = 5 }\n");
      const say = () => spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf-8' }).stdout.trim();
      assert.equal(say(), 'Código de salida 5');
      writeFileSync(join(root, 'language.json'), JSON.stringify({ language: 'en' }));
      assert.equal(say(), 'Exit code 5');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('rechaza un idioma que no existe, sin tocar el guardado', async () => {
    for (const bad of ['xx', '../en', null, { a: 1 }]) assert.equal((await choose(bad)).status, 400);
    assert.equal(saved().language, 'es');
  });
});
