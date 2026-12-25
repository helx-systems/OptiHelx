import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getCpuUsage,
  getRamMetrics,
  formatUptime,
  getNetworkInterfacesSummary,
  getSystemTelemetry,
} from '../lib/system.js';

describe('Telemetría del sistema (system.js)', () => {
  it('getCpuUsage calcula porcentaje de uso entre 0 y 100', async () => {
    const usage = await getCpuUsage(50);
    assert.equal(typeof usage, 'number');
    assert.ok(usage >= 0 && usage <= 100, `Uso de CPU fuera de rango: ${usage}`);
  });

  it('getRamMetrics devuelve total, libre, usado y porcentaje válido', () => {
    const ram = getRamMetrics();
    assert.ok(ram.totalGB > 0, 'Total GB debe ser mayor a 0');
    assert.ok(ram.freeGB >= 0, 'Free GB no debe ser negativo');
    assert.ok(ram.usedGB >= 0, 'Used GB no debe ser negativo');
    assert.ok(ram.usagePercent >= 0 && ram.usagePercent <= 100, 'usagePercent debe estar entre 0 y 100');
  });

  it('formatUptime formatea correctamente segundos a dias, horas y minutos', () => {
    assert.equal(formatUptime(120), '2m');
    assert.equal(formatUptime(3660), '1h 1m');
    assert.equal(formatUptime(90000), '1d 1h 0m');
  });

  it('getNetworkInterfacesSummary retorna array estructurado de interfaces', () => {
    const net = getNetworkInterfacesSummary();
    assert.ok(Array.isArray(net));
    if (net.length > 0) {
      assert.ok(net[0].name);
      assert.ok(net[0].address);
    }
  });

  it('getSystemTelemetry retorna estructura completa con cpu, ram, disks, network y system', async () => {
    const data = await getSystemTelemetry();
    assert.ok(data.timestamp);
    assert.ok(data.cpu);
    assert.ok(data.cpu.model);
    assert.ok(data.cpu.cores > 0);
    assert.ok(data.ram);
    assert.ok(data.ram.totalGB > 0);
    assert.ok(Array.isArray(data.disks));
    assert.ok(Array.isArray(data.network));
    assert.ok(data.system);
    assert.ok(data.system.hostname);
    assert.ok(data.system.uptimeFormatted);
  });
});
