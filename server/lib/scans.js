// Que escanea cada modulo. Lo usan el servidor y la CLI.
import { runCleanupScanNative } from './cleanup.js';
import { runUpdatesScanNative } from './updates.js';
import { runStartupScanNative } from './startup.js';
import { runRamScanNative } from './ram.js';
import { runNetworkScanNative } from './network.js';
import { runServicesScanNative } from './services.js';
import { runPowerScanNative } from './power.js';
import { runAppsScanNative } from './apps.js';
import { runPrivacyScanNative } from './privacy.js';
import { runGamingScanNative } from './gaming.js';
import { runIntegrityScanNative } from './integrity.js';
import { runContextMenuScanNative } from './contextmenu.js';
import { runOemDebloatScanNative } from './oemdebloat.js';
import { runSearchIndexScanNative } from './searchindex.js';
import { runSmartDiskScanNative } from './smartdisk.js';
import { runShaderCacheScanNative } from './shadercache.js';
import { runDevSpaceScanNative } from './devspace.js';

export const SCAN_HANDLERS = {
  cleanup: runCleanupScanNative,
  updates: runUpdatesScanNative,
  startup: runStartupScanNative,
  ram: runRamScanNative,
  network: runNetworkScanNative,
  services: runServicesScanNative,
  power: runPowerScanNative,
  apps: runAppsScanNative,
  privacy: runPrivacyScanNative,
  gaming: runGamingScanNative,
  integrity: runIntegrityScanNative,
  contextmenu: runContextMenuScanNative,
  oemdebloat: runOemDebloatScanNative,
  searchindex: runSearchIndexScanNative,
  smartdisk: runSmartDiskScanNative,
  shadercache: runShaderCacheScanNative,
  devspace: runDevSpaceScanNative,
};

// Los que reciben algo antes de (onOutput, onProgress): cleanup(ageDays),
// ram(cleanMode, minMB), network(bufferbloat) y devspace(places; sin nada, los de la ultima vez).
export const DEFAULT_SCAN_ARGS = { cleanup: [30], ram: ['soft', 50], network: [false], devspace: [undefined] };
