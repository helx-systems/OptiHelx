// Sin servidor ni comandos de Windows: solo funciones de lib/, con handlers e IO
// falsos y los datos en una carpeta temporal.
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'optihelx-maint-'));
process.env.OPTIHELX_DATA_DIR = root;

// Imports con nombre: si falta un punto de sustitucion, el archivo falla al
// enlazar y no llega a ejecutar nada.
const { quickOptimizeEnv, quickFixResult } = await import('../lib/quickoptimize.js');
const { STEP_HANDLERS, applyProfile } = await import('../lib/profiles.js');
const { integrityIO, runIntegrityScanNative } = await import('../lib/integrity.js');
const { deleteDirectoryContents } = await import('../lib/shadercache.js');
const { getConsolidatedStatus } = await import('../lib/status.js');
const { PRIVACY_SETTINGS } = await import('../lib/privacy.js');
const { makeGuard, MODULES, collectFailures, finishJob } = await import('../lib/shared.js');
const { calculateHealthScore } = await import('../lib/healthscore.js');
const { reportRecycle, reportDownloads } = await import('../lib/cleanup.js');
assert.ok(STEP_HANDLERS && integrityIO);

// Red de seguridad: sin PATH, un comando que se escapara no encontraria binario.
process.env.PATH = root;

for (const key of Object.keys(STEP_HANDLERS)) STEP_HANDLERS[key] = async () => {};

/** Handler falso que corre una operacion por el guard real con un resultado fijo. */
const fakeOp = (result, options) => async () => {
  const guard = makeGuard('privacy', { dryRun: false, writeLog: () => {} });
  await guard('operacion falsa', async () => result, {}, options);
};

after(() => rmSync(root, { recursive: true, force: true }));

describe('Optimizar Todo', () => {
  it('no vacia la Papelera ni niega ubicacion, camara o microfono', () => {
    const categories = quickOptimizeEnv('cleanup', false).CLEAN_CATEGORIES.split(',');
    assert.deepEqual(categories.filter((c) => c === 'recycle' || c === 'downloads'), []);

    const ids = quickOptimizeEnv('privacy', false).OPTIMIZE_PRIVACY.split(',')
      .map((t) => (/^\d+$/.test(t) ? PRIVACY_SETTINGS[Number(t) - 1].id : t));
    const devices = ['location', 'camera', 'microphone'];
    assert.deepEqual(ids.filter((id) => devices.includes(id)), []);
    assert.equal(ids.length, PRIVACY_SETTINGS.length - devices.length);
  });
});

describe('tarjeta de privacidad', () => {
  const fix = (privacy) => calculateHealthScore({ privacy }).quickFixes.find((f) => f.id === 'privacy');

  it('no se ofrece si solo quedan los ajustes que el boton no toca', () => {
    assert.equal(fix({ totalSettings: 16, hardenedCount: 13, pendingIds: ['location', 'camera', 'microphone'] }), undefined);
  });

  it('cuenta solo lo que va a tocar', () => {
    assert.match(fix({ totalSettings: 16, hardenedCount: 12, pendingIds: ['ads', 'location', 'camera', 'microphone'] }).desc, / 1 opciones/);
  });

  it('un reporte viejo sin pendingIds se sigue ofreciendo', () => {
    assert.match(fix({ totalSettings: 16, hardenedCount: 3 }).desc, /las opciones pendientes/);
  });
});

describe('limpieza que no pudo ejecutarse', () => {
  it('Papelera y Descargas inaccesibles cuentan como fallo', async () => {
    const { failures } = await collectFailures(async () => {
      assert.match(reportRecycle({ ok: false, freedBytes: 0 }), /ERROR/);
      assert.match(reportDownloads({ error: true, deleted: 0, freedBytes: 0 }), /ERROR/);
    });
    assert.equal(failures.length, 2);
  });

  it('con archivos en uso no hay fallo', async () => {
    const { failures } = await collectFailures(async () => {
      reportRecycle({ ok: true, errors: 3, freedBytes: 0 });
      reportDownloads({ error: false, deleted: 2, freedBytes: 0 });
    });
    assert.deepEqual(failures, []);
  });
});

describe('un comando fallido no es un exito', () => {
  const events = async (task) => {
    const sent = [];
    await finishJob(task, (event, data) => sent.push([event, data]));
    return sent;
  };
  const ok = [['done', { exitCode: 0, timedOut: false }]];

  it('el trabajo cierra con error y exitCode 1', async () => {
    const [error, done] = await events(fakeOp({ code: 5 }));
    assert.equal(error[0], 'error');
    assert.match(error[1], /operacion falsa/);
    assert.deepEqual(done, ['done', { exitCode: 1, timedOut: false }]);
  });

  it('una excepcion tambien cierra con exitCode 1', async () => {
    assert.deepEqual(await events(async () => { throw new Error('boom'); }),
      [['error', 'boom'], ['done', { exitCode: 1, timedOut: false }]]);
  });

  it('no emite nada si el trabajo ya se cerro', async () => {
    const sent = [];
    assert.equal(await finishJob(async () => {}, (e) => sent.push(e), () => false), false);
    assert.deepEqual(sent, []);
  });

  it('un fallo esperado (sc stop 1062) sigue siendo exito', async () => {
    assert.deepEqual(await events(fakeOp({ code: 1062 }, { tolerate: (r) => r.code === 1062 })), ok);
  });

  it('3010 (exito, requiere reinicio) no es un fallo', async () => {
    assert.deepEqual(await events(fakeOp({ code: 3010 })), ok);
  });

  it('Optimizar Todo marca el modulo fallido', async () => {
    const { failures } = await collectFailures(fakeOp({ code: 1 }));
    const result = quickFixResult({ id: 'privacy', module: 'privacy' }, failures, []);
    assert.equal(result.success, false);
    assert.match(result.error, /operacion falsa/);
  });

  it('el perfil devuelve ok=false', async () => {
    STEP_HANDLERS.privacy = fakeOp({ code: 1 });
    const res = await applyProfile('battery');
    assert.equal(res.ok, false);
    assert.equal(res.results[0].ok, false);
  });

  it('purgar un directorio de cache cuenta como exito para el guard', async () => {
    const dir = join(root, 'cache');
    mkdirSync(dir);
    writeFileSync(join(dir, 'a.bin'), 'x');
    const res = await deleteDirectoryContents(dir, false, () => {});
    assert.equal(res.ok, true);
    assert.equal(res.deletedCount, 1);
  });
});

describe('integridad sin verificar', () => {
  const report = () => {
    const dir = join(MODULES.integrity.dir, 'reports');
    const counts = JSON.parse(readFileSync(join(dir, MODULES.integrity.countsFile), 'utf-8'));
    return { counts, text: readFileSync(counts.reportPath, 'utf-8') };
  };

  it('DISM y SFC sin resultado no se informan como sanos', async () => {
    integrityIO.run = async () => ({ code: 740, stdout: '', stderr: '' });
    await runIntegrityScanNative(() => {});
    const { counts, text } = report();
    assert.match(text, /no se pudo verificar/i);
    assert.doesNotMatch(text, /saludable|íntegros/);
    assert.equal(counts.healthy, null);
    assert.equal(getConsolidatedStatus().integrity.healthy, null);
  });

  it('sin escaneo previo el estado es desconocido, no sano', () => {
    rmSync(join(MODULES.integrity.dir, 'reports'), { recursive: true, force: true });
    assert.equal(getConsolidatedStatus().integrity.healthy, null);
  });
});

describe('salud del sistema', () => {
  const write = (key, counts) => {
    const dir = join(MODULES[key].dir, 'reports');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, MODULES[key].countsFile), JSON.stringify(counts));
  };
  const pillar = (health, category) => health.breakdown.find((b) => b.category === category);

  it('sin escaneos la nota es parcial y no presenta pilares como perfectos', () => {
    for (const key of Object.keys(MODULES)) rmSync(join(MODULES[key].dir, 'reports'), { recursive: true, force: true });
    const health = calculateHealthScore(getConsolidatedStatus(), { ram: { usedPercent: 90 } });
    assert.deepEqual(health.breakdown.filter((b) => b.measured).map((b) => b.category), ['Memoria RAM']);
    assert.equal(health.grade, 'Parcial');
    assert.deepEqual(health.quickFixes, []);
    assert.equal(health.score, 40);
    assert.equal(calculateHealthScore(getConsolidatedStatus()).score, null);
  });

  it('el inicio y la cache del navegador del reporte real restan puntos', () => {
    write('startup', { date: '2026-01-01', startup_programs: { count: 15 } });
    write('cleanup', { date: '2026-01-01', temp: { total_mb: 0 }, browser_cache: { total_mb: 6000 } });
    const health = calculateHealthScore(getConsolidatedStatus());
    assert.equal(pillar(health, 'Inicio de Sistema').score, 7);
    assert.equal(pillar(health, 'Almacenamiento').score, 8);
  });
});
