import { totalmem, freemem } from 'os';
import {
  spawnCapture, isAdminWindows, parseCsvLine,
  makeLogger, makeGuard, prepareReport, finishReport, errText, reportFailure,
} from './shared.js';
import { t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// RAM optimizer — ejecucion nativa en Node (sin powershell.exe)
//
// Escanea procesos por uso de memoria (tasklist) y RAM total/libre (wmic).
// La accion mata procesos seleccionados con taskkill, omitiendo procesos
// criticos del sistema.
// ═══════════════════════════════════════════════════════

// Script de PowerShell embebido (una sola invocacion -Command, igual al
// patron ya usado para EmptyWorkingSet mas abajo) que llama a la API nativa
// NtSetSystemInformation(SystemMemoryListInformation=80, MemoryPurgeStandbyList=4)
// para vaciar de verdad la "standby list" de Windows - la misma tecnica que
// usa RAMMap/EmptyStandbyList.exe de Sysinternals. A diferencia de
// EmptyWorkingSet (que solo mueve paginas de un proceso a standby),
// esto SI reduce el "RAM en uso" reportado por el sistema.
//
// No toca ningun proceso - es pura limpieza de cache de memoria, por eso es
// seguro de correr sin pedir seleccion de procesos. Requiere permisos de
// administrador (SeProfileSingleProcessPrivilege/SeIncreaseQuotaPrivilege);
// si el proceso del servidor no corre elevado, NtSetSystemInformation
// devuelve STATUS_PRIVILEGE_NOT_HELD y no se intenta nada destructivo.
const PURGE_STANDBY_LIST_SCRIPT = `
$src = @"
using System;
using System.Runtime.InteropServices;
public class D1MemoryPurge {
    [DllImport("ntdll.dll")]
    public static extern int NtSetSystemInformation(int SystemInformationClass, IntPtr SystemInformation, int SystemInformationLength);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetCurrentProcess();
    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool LookupPrivilegeValue(string lpSystemName, string lpName, out long lpLuid);
    [StructLayout(LayoutKind.Sequential)]
    public struct TokPriv1Luid { public int Count; public long Luid; public int Attr; }
    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool AdjustTokenPrivileges(IntPtr TokenHandle, bool DisableAllPrivileges, ref TokPriv1Luid NewState, int BufferLength, IntPtr PreviousState, IntPtr ReturnLength);
    const uint TOKEN_ADJUST_PRIVILEGES = 0x0020;
    const uint TOKEN_QUERY = 0x0008;
    const int SE_PRIVILEGE_ENABLED = 0x00000002;
    const int ERROR_NOT_ALL_ASSIGNED = 1300;
    // ponytail: devuelve si el token REALMENTE tenia el privilegio (AdjustTokenPrivileges
    // puede devolver exito y no asignar nada - hay que chequear GetLastError igual).
    static bool EnablePrivilege(string privilege) {
        IntPtr hToken;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, out hToken)) return false;
        TokPriv1Luid tp;
        tp.Count = 1;
        tp.Attr = SE_PRIVILEGE_ENABLED;
        if (!LookupPrivilegeValue(null, privilege, out tp.Luid)) return false;
        bool ok = AdjustTokenPrivileges(hToken, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
        return ok && Marshal.GetLastWin32Error() != ERROR_NOT_ALL_ASSIGNED;
    }
    public static string PurgeStandbyListDiag() {
        bool p1 = EnablePrivilege("SeProfileSingleProcessPrivilege");
        bool p2 = EnablePrivilege("SeIncreaseQuotaPrivilege");
        IntPtr ptr = Marshal.AllocHGlobal(4);
        Marshal.WriteInt32(ptr, 4); // MemoryPurgeStandbyList
        int status;
        try {
            status = NtSetSystemInformation(80, ptr, 4); // SystemMemoryListInformation
        } finally {
            Marshal.FreeHGlobal(ptr);
        }
        return status + "|" + p1 + "|" + p2;
    }
}
"@
Add-Type -TypeDefinition $src -Language CSharp
Write-Output ("NTSTATUS:" + [D1MemoryPurge]::PurgeStandbyListDiag())
`;

// EmptyWorkingSet no es un metodo de System.Diagnostics.Process: hay que llamar a psapi.
// Los procesos de otros usuarios no se dejan abrir sin administrador; por eso se cuentan.
const EMPTY_WORKING_SETS_SCRIPT = `
$src = @"
using System;
using System.Runtime.InteropServices;
public class D1WorkingSet {
    [DllImport("psapi.dll", SetLastError = true)]
    public static extern bool EmptyWorkingSet(IntPtr hProcess);
}
"@
Add-Type -TypeDefinition $src -Language CSharp
$done = 0
$total = 0
foreach ($p in Get-Process) {
  $total++
  try { if ([D1WorkingSet]::EmptyWorkingSet($p.Handle)) { $done++ } } catch {}
}
Write-Output "TRIMMED:$done/$total"
`;

const CRITICAL_PROCESSES = [
  'System Idle Process', 'System', 'svchost.exe', 'services.exe',
  'wininit.exe', 'lsass.exe', 'csrss.exe', 'winlogon.exe', 'smss.exe',
  'spoolsv.exe', 'MsMpEng.exe', 'MsMpEngCp.exe', 'SecurityHealthService.exe',
  'senseir.exe', 'MsSense.exe', 'SearchIndexer.exe', 'SIHClient.exe',
  'conhost.exe', 'dwm.exe', 'explorer.exe', 'RuntimeBroker.exe',
  'sihost.exe', 'taskhostw.exe', 'ctfmon.exe', 'fontdrvhost.exe',
  'LogonUI.exe', 'WmiPrvSE.exe',
];

// No son criticos para Windows, pero terminarlos pierde trabajo/estado del
// usuario (pestañas, sesiones, sincronizacion en curso) sin previo aviso.
// Se muestran aparte y NUNCA se incluyen en "seguro de liberar" ni en
// "Seleccionar todos" del dashboard - el usuario debe elegirlos a mano.
const RISKY_PROCESSES = [
  'Code.exe', 'OpenCode.exe', 'claude.exe', 'devenv.exe', 'idea64.exe',
  'pycharm64.exe', 'WindowsTerminal.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe',
  'brave.exe', 'chrome.exe', 'msedge.exe', 'firefox.exe', 'opera.exe',
  'OneDrive.exe', 'Dropbox.exe', 'GoogleDriveFS.exe',
  'Discord.exe', 'Slack.exe', 'Teams.exe', 'ms-teams.exe', 'Outlook.exe', 'Thunderbird.exe',
  'Docker Desktop.exe', 'com.docker.backend.exe', 'vmware.exe', 'VirtualBox.exe',
  'KeePass.exe', 'KeePassXC.exe', '1Password.exe',
];

// Diccionario nombre → descripcion legible para humanos. Procesos sin ventana
// que esten aqui se clasifican 'safe_known' (identificados, seguros de liberar).
// Los que no esten en critical/risky/known se clasifican 'unknown' (no
// identificados, el usuario los libera bajo su criterio).
const KNOWN_PROCESSES = {
  get 'Memory Compression.exe'() { return t('Compresor de memoria de Windows'); },
  get 'Memory Compression'() { return t('Compresor de memoria de Windows'); },
  get 'Registry.exe'() { return t('Registro del sistema'); },
  get 'Registry'() { return t('Registro del sistema'); },
  get 'Secure System.exe'() { return t('Proceso seguro del sistema'); },
  get 'Secure System'() { return t('Proceso seguro del sistema'); },
  get 'audiodg.exe'() { return t('Grafico de audio de Windows'); },
  get 'backgroundTaskHost.exe'() { return t('Host de tareas en segundo plano'); },
  get 'CompPkgSrv.exe'() { return t('Servicio de paquetes de componentes'); },
  get 'dasHost.exe'() { return t('Host de asociacion de dispositivos'); },
  'mDNSResponder.exe': 'Bonjour (multicast DNS)',
  get 'nsi.exe'() { return t('Interfaz de servicios de red'); },
  get 'smartscreen.exe'() { return t('Filtro de SmartScreen'); },
  get 'SpeechRuntime.exe'() { return t('Tiempo de ejecucion de voz'); },
  get 'tiledatamodelsvc.exe'() { return t('Servicio de modelos de datos'); },
  get 'TimeBrokerSrv.exe'() { return t('Servicio de broker de tiempo'); },
  get 'UsoSvc.exe'() { return t('Servicio de sesion de actualizacion'); },
  get 'VSSVC.exe'() { return t('Servicio de copias de sombra'); },
  get 'waasmedic.exe'() { return t('Asistente de Windows Update'); },
  get 'WpnService.exe'() { return t('Servicio de notificaciones push'); },
  get 'WpnUserService.exe'() { return t('Servicio de notificaciones de usuario'); },
  get 'TabSvc.exe'() { return t('Servicio de texto a voz'); },
  get 'wlms.exe'() { return t('Administrador de licencias de Windows'); },
  get 'UserOOBEBroker.exe'() { return t('Configuracion posterior a instalacion'); },
  get 'NisSrv.exe'() { return t('Inspeccion de red de Defender'); },
  get 'SgrmBroker.exe'() { return t('Broker de seguridad del sistema'); },
  get 'NVIDIA Overlay.exe'() { return t('Superposicion NVIDIA'); },
  get 'nvcontainer.exe'() { return t('Contenedor NVIDIA'); },
  get 'nvtray.exe'() { return t('Bandeja NVIDIA'); },
  'radeonsoftware.exe': 'Software AMD Radeon',
  get 'lghub_agent.exe'() { return t('Agente Logitech G Hub'); },
  get 'lghub_updater.exe'() { return t('Actualizador Logitech'); },
  get 'steamwebhelper.exe'() { return t('Asistente web Steam'); },
  get 'SteamService.exe'() { return t('Servicio Steam'); },
  'RtkAudUService.exe': 'Audio Realtek',
  get 'ShellExperienceHost.exe'() { return t('Interfaz de inicio de Windows'); },
  get 'SearchApp.exe'() { return t('Busqueda de Windows'); },
  get 'widgets.exe'() { return t('Widgets de Windows'); },
  get 'WidgetService.exe'() { return t('Servicio de Widgets'); },
  get 'GameBar.exe'() { return t('Barra de juego de Windows'); },
  get 'GameBarPresenceWriter.exe'() { return t('Presencia de juego'); },
  get 'PhoneExperienceHost.exe'() { return t('Experiencia de telefono'); },
  'OfficeClickToRun.exe': 'Microsoft Office',
  get 'AdobeIPCBroker.exe'() { return t('Broker de IPC de Adobe'); },
  get 'CCLibrary.exe'() { return t('Biblioteca Creative Cloud'); },
  'Creative Cloud.exe': 'Adobe Creative Cloud',
  get 'CoreSync.exe'() { return t('Sincronizacion de Adobe'); },
  // 'node.exe' deliberadamente NO esta aqui: es un nombre generico que usa
  // cualquier programa basado en Node (servidores de desarrollo, extensiones,
  // CLIs), no solo este dashboard. Verlo en la lista no le dice al usuario
  // que proceso es realmente, asi que cae en 'unknown' (seleccion manual).
  get 'ollama app.exe'() { return t('Ollama (IA local)'); },
  get 'OneDrive.Sync.Service.exe'() { return t('Sincronizacion de OneDrive'); },
  get 'SearchProtocolHost.exe'() { return t('Host de busqueda'); },
  get 'SearchFilterHost.exe'() { return t('Filtro de busqueda'); },
};

// Lookups insensibles a mayusculas (tasklist no garantiza el casing exacto
// del .exe original) - construidos una sola vez a partir de las listas/dict de arriba.
const CRITICAL_SET_LOWER = new Set(CRITICAL_PROCESSES.map((n) => n.toLowerCase()));
const RISKY_SET_LOWER = new Set(RISKY_PROCESSES.map((n) => n.toLowerCase()));
const KNOWN_LOWER = new Map(Object.keys(KNOWN_PROCESSES).map((n) => [n.toLowerCase(), n]));

/** PIDs del propio servidor y sus procesos ancestros (terminal, shell, etc.) - nunca tocar. */
async function getProtectedPids() {
  const protected_ = new Set([process.pid]);
  try {
    const r = await spawnCapture('wmic', ['process', 'get', 'ProcessId,ParentProcessId', '/FORMAT:CSV']);
    if (r.code !== 0) return protected_;
    const parentOf = new Map();
    for (const line of r.stdout.trim().split(/\r?\n/)) {
      const cols = parseCsvLine(line);
      if (cols.length < 3) continue;
      const ppid = parseInt(cols[1], 10);
      const pid = parseInt(cols[2], 10);
      if (!Number.isNaN(pid) && !Number.isNaN(ppid)) parentOf.set(pid, ppid);
    }
    let cur = process.pid;
    const seen = new Set();
    while (parentOf.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = parentOf.get(cur);
      if (cur === 0 || protected_.has(cur)) break;
      protected_.add(cur);
    }
  } catch {}
  return protected_;
}

/** Filas de `tasklist /V /FO CSV /NH`. La memoria usa el separador de miles del equipo. */
function parseTasklist(stdout) {
  const processes = [];
  for (const line of stdout.trim().split(/\r?\n/)) {
    const cols = parseCsvLine(line);
    if (cols.length < 9) continue;
    const memMB = Math.round((parseInt(cols[4].replace(/\D/g, ''), 10) || 0) / 1024);
    const windowTitle = cols[8].trim();
    const hasWindow = windowTitle !== '' && windowTitle.toUpperCase() !== 'N/A';
    if (memMB > 0) processes.push({ name: cols[0], pid: parseInt(cols[1], 10), memMB, hasWindow });
  }
  return processes;
}

/**
 * Clasifica un proceso: 'critical' (sistema, nunca tocar), 'risky' (estado de
 * usuario, requiere seleccion manual), 'safe_known' (identificado, seguro de
 * liberar en bloque) o 'unknown' (no identificado, el usuario decide).
 *
 * `hasWindow` (ventana visible, vista en la columna "Window Title" de
 * `tasklist /V`) es la señal generica: no depende de que app sea ni de quien
 * la use, asi que generaliza a cualquier usuario/maquina. RISKY_PROCESSES es
 * solo un respaldo para apps con estado valioso que pueden no tener ventana
 * visible en el momento del escaneo (ej. OneDrive sincronizando, un IDE con
 * la ventana minimizada en otra sesion).
 */
function classifyProcessTier(name, hasWindow) {
  const lower = name.toLowerCase();
  if (CRITICAL_SET_LOWER.has(lower)) return 'critical';
  if (hasWindow || RISKY_SET_LOWER.has(lower)) return 'risky';
  if (KNOWN_LOWER.has(lower)) return 'safe_known';
  return 'unknown';
}

export async function runRamScanNative(cleanMode, minMB, onOutput) {
  const paths = prepareReport('ram');
  const { today, reportPath } = paths;

  onOutput(t('Obteniendo memoria del sistema...'));

  // ── RAM total/libre via os native y wmic ──
  let totalRamMB = Math.round(totalmem() / (1024 * 1024));
  let freeRamMB = Math.round(freemem() / (1024 * 1024));
  let usedRamMB = totalRamMB - freeRamMB;
  let usagePercent = totalRamMB > 0 ? Math.round((usedRamMB / totalRamMB) * 100) : 0;

  const memResult = await spawnCapture('wmic', ['OS', 'get', 'TotalVisibleMemorySize,FreePhysicalMemory', '/FORMAT:CSV'], 2000);
  if (memResult.code === 0) {
    const lines = memResult.stdout.trim().split(/\r?\n/);
    const dataLine = lines.filter((l) => /^\w/.test(l))[1];
    if (dataLine) {
      const cols = parseCsvLine(dataLine);
      const freeKB = parseInt(cols[1], 10) || 0;
      const totalKB = parseInt(cols[2], 10) || 0;
      if (totalKB > 0) {
        totalRamMB = Math.round(totalKB / 1024);
        freeRamMB = Math.round(freeKB / 1024);
        usedRamMB = totalRamMB - freeRamMB;
        usagePercent = totalRamMB > 0 ? Math.round((usedRamMB / totalRamMB) * 100) : 0;
      }
    }
  }

  // ── Procesos via tasklist (/V agrega la columna "Window Title", que es la
  // señal generica de "tiene ventana visible" - no depende del nombre de la app) ──
  onOutput(t('Listando procesos...'));
  const procResult = await spawnCapture('tasklist', ['/V', '/FO', 'CSV', '/NH']);
  const processes = procResult.code === 0 ? parseTasklist(procResult.stdout) : [];

  processes.sort((a, b) => b.memMB - a.memMB);
  const protectedPids = await getProtectedPids();
  for (const p of processes) {
    p.tier = protectedPids.has(p.pid) ? 'critical' : classifyProcessTier(p.name, p.hasWindow);
    p.knownDesc = KNOWN_PROCESSES[KNOWN_LOWER.get(p.name.toLowerCase())] || null;
  }

  const knownProcs = processes.filter((p) => p.tier === 'safe_known');
  const unknownProcs = processes.filter((p) => p.tier === 'unknown');
  const riskyProcs = processes.filter((p) => p.tier === 'risky');
  const criticalProcs = processes.filter((p) => p.tier === 'critical');
  const threshold = minMB;
  let topCandidates = knownProcs.filter((p) => p.memMB >= threshold).slice(0, 20);
  let deepUnknownPids = new Set();
  if (cleanMode === 'deep') {
    const deepUnknown = unknownProcs
      .filter((p) => !p.hasWindow && p.memMB >= threshold)
      .sort((a, b) => b.memMB - a.memMB)
      .slice(0, 10);
    topCandidates = [...topCandidates, ...deepUnknown];
    deepUnknownPids = new Set(deepUnknown.map((p) => p.pid));
  }
  const riskyCandidates = riskyProcs.filter((p) => p.memMB >= threshold).slice(0, 20);
  // Excluye los que el modo profundo ya metio en topCandidates, para no
  // mostrarlos (y poder seleccionarlos) por duplicado en ambas listas.
  const unknownCandidates = unknownProcs
    .filter((p) => p.memMB >= threshold && !deepUnknownPids.has(p.pid))
    .slice(0, 20);

  // ── Build report ──
  const fmt = (v) => `${v} MB (${(v / 1024).toFixed(1)} GB)`;
  const lines = [
    t('# Reporte de uso de RAM - {today}', { today }), '',
    t('## Resumen de memoria'), '',
    t('- RAM total: {totalRamMB}', { totalRamMB: fmt(totalRamMB) }),
    t('- RAM en uso: {usedRamMB}', { usedRamMB: fmt(usedRamMB) }),
    t('- RAM libre: {freeRamMB}', { freeRamMB: fmt(freeRamMB) }),
    t('- Uso: {usagePercent}%', { usagePercent }), '',
    t('## Procesos identificados (mayor consumo)'), '',
  ];

  if (topCandidates.length > 0) {
    lines.push('```');
    for (const p of topCandidates) {
      const desc = p.knownDesc ? ` — ${p.knownDesc}` : '';
      const label = p.tier === 'unknown' ? t('(incluido por modo profundo)') : t('(seguro de liberar)');
      lines.push(`[${p.pid}] ${p.name}  ${p.memMB} MB${desc}  ${label}`);
    }
    lines.push('```');
  } else {
    lines.push(t('No hay procesos candidatos con consumo >= {threshold} MB.', { threshold }));
  }
  lines.push('');

  lines.push(t('## Procesos no recomendados (revisar antes de cerrar)'), '');
  lines.push(t('Editores, navegadores, sincronizacion, chat y similares: cerrarlos sin guardar pierde tu trabajo o sesion. No se preseleccionan ni se incluyen en "Seleccionar todos".'), '');
  if (riskyCandidates.length > 0) {
    lines.push('```');
    for (const p of riskyCandidates) {
      lines.push(t('[{pid}] {name}  {memMB} MB  (no recomendado)', { pid: p.pid, name: p.name, memMB: p.memMB }));
    }
    lines.push('```');
  } else {
    lines.push(t('No hay procesos de esta categoria con consumo significativo.'));
  }
  lines.push('');

  lines.push(t('## Procesos no identificados (revisar antes de liberar)'), '');
  lines.push(t('Procesos en segundo plano sin descripcion conocida. No se incluyen en "Seleccionar todos". Puede liberarlos manualmente uno por uno.'), '');
  if (unknownCandidates.length > 0) {
    lines.push('```');
    for (const p of unknownCandidates) {
      lines.push(t('[{pid}] {name}  {memMB} MB  (no identificado)', { pid: p.pid, name: p.name, memMB: p.memMB }));
    }
    lines.push('```');
  } else {
    lines.push(t('No hay procesos no identificados con consumo significativo.'));
  }
  lines.push('');

  lines.push(t('## Todos los procesos ({length})', { length: processes.length }), '');
  lines.push(t('- Identificados (seguros de liberar): {length}', { length: knownProcs.length }));
  lines.push(t('- No identificados (revisar antes): {length}', { length: unknownProcs.length }));
  lines.push(t('- No recomendados (editores/navegadores/sync/chat): {length}', { length: riskyProcs.length }));
  lines.push(t('- Procesos criticos (no tocar): {length}', { length: criticalProcs.length }));
  lines.push('');

  const top5 = topCandidates.slice(0, 5).map((p) => ({ name: p.name, pid: p.pid, mb: p.memMB, desc: p.knownDesc }));
  finishReport(paths, lines, {
    date: today, reportPath,
    total_mb: totalRamMB, used_mb: usedRamMB, free_mb: freeRamMB,
    usage_percent: usagePercent,
    total_processes: processes.length,
    known_processes: knownProcs.length,
    unknown_processes: unknownProcs.length,
    risky_processes: riskyProcs.length,
    critical_processes: criticalProcs.length,
    top_processes: top5,
    // Antes esto era `false` fijo: el dashboard no podia distinguir "no hay
    // procesos" de "el escaneo fallo".
    error: processes.length === 0,
  }, onOutput,
  // Por PID, no por indice: la accion re-valida el tier del PID en vivo antes
  // de matar nada. Los criticos no viajan, no son seleccionables.
  {
    known: knownProcs.map((p) => ({ pid: p.pid, name: p.name, memMB: p.memMB, desc: p.knownDesc })),
    unknown: unknownProcs.map((p) => ({ pid: p.pid, name: p.name, memMB: p.memMB })),
    risky: riskyProcs.map((p) => ({ pid: p.pid, name: p.name, memMB: p.memMB })),
  });
}

/** Termina procesos seleccionados por el usuario (via taskkill). */
export async function runRamActionNative(envVars, onOutput) {
  const writeLog = makeLogger('ram', onOutput);
  const dryRun = envVars.DRY_RUN === 'true';
  const guard = makeGuard('ram', { dryRun, writeLog });

  const totalMB = Math.round(totalmem() / (1024 * 1024));
  const freeBeforeMB = Math.round(freemem() / (1024 * 1024));
  const usedBeforeMB = totalMB - freeBeforeMB;

  writeLog(t('=== Liberacion de RAM - inicio{mode} ===', { mode: dryRun ? t(' (SIMULACION)') : '' }));
  writeLog(t('Estado inicial: {usedBeforeMB} MB usados / {freeBeforeMB} MB libres ({totalMB} MB total)', { usedBeforeMB, freeBeforeMB, totalMB }));

  // Seleccion por PID (no por posicion en una lista): el frontend manda los
  // PIDs reales mostrados en el reporte.
  const parsePidSelection = (selection) => {
    const trimmed = (selection || '').trim();
    if (trimmed === '') return [];
    return trimmed.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isInteger(n) && n > 0);
  };

  const knownPids = parsePidSelection(envVars.OPTIMIZE_PROCESSES);
  const unknownPids = parsePidSelection(envVars.UNKNOWN_PROCESSES);
  const riskyPids = parsePidSelection(envVars.RISKY_PROCESSES);
  const hasPids = knownPids.length > 0 || unknownPids.length > 0 || riskyPids.length > 0;

  let allProcesses = [];
  if (hasPids) {
    // Re-escanear procesos actuales solo si hay PIDs a terminar
    const procResult = await spawnCapture('tasklist', ['/V', '/FO', 'CSV', '/NH']);
    if (procResult.code === 0) allProcesses = parseTasklist(procResult.stdout);

    const protectedPids = await getProtectedPids();
    for (const p of allProcesses) {
      p.tier = protectedPids.has(p.pid) ? 'critical' : classifyProcessTier(p.name, p.hasWindow);
    }
  } else {
    writeLog(t('No se especificaron procesos para finalizar. Procediendo a purga de memoria del sistema...'));
  }

  const byPid = new Map(allProcesses.map((p) => [p.pid, p]));

  let killed = 0, errors = 0, freedMB = 0;

  /**
   * Mata un PID solo si SIGUE existiendo y su tier actual (re-derivado en
   * este mismo instante, no el que tenia en el escaneo) sigue siendo
   * compatible con la categoria que el usuario eligio. Nunca confia en que
   * "estaba en la lista de candidatos" siga siendo cierto - re-valida en
   * vivo, porque la clasificacion (sobre todo 'critical' por proteccion de
   * PID propio/ancestro) puede cambiar entre el escaneo y este momento.
   */
  async function killIfStillEligible(pid, allowedTiers, label) {
    const p = byPid.get(pid);
    if (!p) {
      writeLog(t('OMITIDO (ya no existe): PID {pid}', { pid }));
      return;
    }
    if (!allowedTiers.includes(p.tier)) {
      if (!dryRun) reportFailure(t('{name}: ya no es seguro cerrarlo', { name: p.name }));
      writeLog(t('OMITIDO (clasificacion cambio a \'{tier}\', ya no es seguro liberarlo automaticamente): {name} (PID: {pid})', { tier: p.tier, name: p.name, pid }));
      return;
    }
    const r = await guard(
      t('Terminar {name} (PID {pid}, {memMB} MB)', { name: p.name, pid, memMB: p.memMB }),
      () => spawnCapture('taskkill', ['/PID', String(pid), '/F']),
      // Sin previousValue: un proceso terminado no se puede restaurar.
      { target: `${p.name} (PID ${pid})`, memMB: p.memMB, tier: p.tier },
      // 128: el proceso ya habia terminado.
      { tolerate: (res) => res.code === 128 },
    );
    if (r.simulated) return;
    if (r.ok) {
      killed++;
      freedMB += p.memMB;
      writeLog(t('Liberado{label}: {name} (PID: {pid}) - {memMB} MB', { label, name: p.name, pid, memMB: p.memMB }));
    } else {
      errors++;
      writeLog(t('ERROR liberando {name} (PID: {pid}): {error}', { name: p.name, pid, error: errText(r) }));
    }
  }

  for (const pid of knownPids) {
    await killIfStillEligible(pid, ['safe_known', 'unknown'], '');
  }
  for (const pid of unknownPids) {
    await killIfStillEligible(pid, ['unknown'], t(' (no identificado)'));
  }
  for (const pid of riskyPids) {
    await killIfStillEligible(pid, ['risky'], t(' (no recomendado, confirmado por el usuario)'));
  }

  if (knownPids.length === 0 && unknownPids.length === 0 && riskyPids.length === 0) {
    writeLog(t('No se seleccionaron procesos para liberar.'));
  } else {
    writeLog(t('Procesos terminados: {killed}, Errores: {errors}, RAM liberada: ~{freedMB} MB', { killed, errors, freedMB }));
  }

  // Liberar memoria standby via EmptyWorkingSet (mueve paginas de cada
  // proceso a la standby list - no reduce el "RAM en uso" reportado por si
  // solo, ver vaciado real de standby list mas abajo).
  //
  // Pasa por el guard igual que taskkill: aunque no mata nada, MUTA el estado
  // de memoria de todos los procesos del sistema. Antes corria incluso en
  // simulacion, o sea que "Ver que va a pasar" en RAM vaciaba working sets de
  // verdad — justo lo que la simulacion promete no hacer.
  writeLog(t('Liberando working sets...'));
  const standbyResult = await guard(
    t('Vaciar el working set de los procesos (EmptyWorkingSet)'),
    async () => {
      const r = await spawnCapture('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', EMPTY_WORKING_SETS_SCRIPT]);
      const [, done = 0, total = 0] = r.stdout.match(/TRIMMED:(\d+)\/(\d+)/) ?? [];
      return { ...r, done: Number(done), total: Number(total), ok: r.code === 0 && Number(done) > 0 };
    },
    // Sin previousValue: el estado de memoria previo no se puede restaurar.
    { target: t('working sets del sistema') },
    { transient: true },
  );
  if (!standbyResult.simulated) {
    writeLog(standbyResult.ok
      ? t('Working sets liberados en {done} de {total} procesos.', { done: standbyResult.done, total: standbyResult.total })
      : t('Error al liberar working sets: no funcionó en ningún proceso. {error}', { error: errText({ stderr: standbyResult.stderr }) }));
  }

  // Vaciado real de la standby list (requiere administrador). Esto SI baja
  // el % de uso de RAM reportado, a diferencia de EmptyWorkingSet.
  const isAdmin = await isAdminWindows();
  if (!isAdmin) {
    writeLog(t('Vaciar lista en espera: OMITIDO (requiere ejecutar el servidor como administrador).'));
  } else {
    writeLog(t('Vaciando lista en espera (standby list)...'));
    const purgeResult = await guard(
      t('Vaciar la lista en espera de memoria (standby list)'),
      () => spawnCapture('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', PURGE_STANDBY_LIST_SCRIPT,
      ]),
      { target: t('standby list del sistema') },
      { transient: true },
    );
    if (!purgeResult.simulated) {
      const m = (purgeResult.stdout || '').match(/NTSTATUS:(-?\d+)\|(True|False)\|(True|False)/);
      const status = m ? parseInt(m[1], 10) : null;
      if (purgeResult.code === 0 && status === 0) {
        writeLog(t('Lista en espera vaciada correctamente.'));
      } else if (m && (m[2] === 'False' || m[3] === 'False')) {
        if (purgeResult.ok) reportFailure(t('Vaciar la lista en espera de memoria'));
        writeLog(t('ERROR vaciando lista en espera: el token de administrador no tiene el privilegio necesario (SeProfileSingleProcessPrivilege={profile}, SeIncreaseQuotaPrivilege={quota}). Revisa la directiva de seguridad local "Asignacion de derechos de usuario".', { profile: m[2], quota: m[3] }));
      } else {
        if (purgeResult.ok) reportFailure(t('Vaciar la lista en espera de memoria'));
        writeLog(t('ERROR vaciando lista en espera (NTSTATUS={status}): {stderr}', { status: status ?? t('desconocido'), stderr: (purgeResult.stderr || '').trim().slice(0, 200) }));
      }
    }
  }

  writeLog(t('=== Liberacion de RAM - fin ==='));

  const freeAfterMB = Math.round(freemem() / (1024 * 1024));
  const usedAfterMB = totalMB - freeAfterMB;
  const netFreedMB = Math.max(0, freeAfterMB - freeBeforeMB);
  const totalReportedFreed = dryRun ? 0 : (netFreedMB > 0 ? netFreedMB : freedMB);

  writeLog(t('Resultado final: {usedAfterMB} MB usados / {freeAfterMB} MB libres | Recuperado: ~{totalReportedFreed} MB', { usedAfterMB, freeAfterMB, totalReportedFreed }));

  return {
    ok: true,
    dryRun,
    metrics: {
      totalMB,
      usedBeforeMB,
      usedAfterMB,
      freeBeforeMB,
      freeAfterMB,
      freedMB: totalReportedFreed,
      processesKilled: killed,
    },
  };
}
