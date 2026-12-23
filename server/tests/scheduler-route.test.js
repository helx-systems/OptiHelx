import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

it('POST /api/scheduler/profiles ignora el scriptsDir del cliente', async () => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();

  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await once(server.stdout, 'data');
    const res = await fetch(`http://127.0.0.1:${port}/api/scheduler/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: 'gaming', time: '10:00', dryRun: true, scriptsDir: 'C:\\ajeno' }),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.ok(body.trCommand.includes('Run-Scheduled.ps1'));
    assert.ok(!body.trCommand.includes('ajeno'));
  } finally {
    server.kill();
  }
});
