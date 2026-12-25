import {
  isAdminWindows, queryRegistryValue, spawnCapture, systemPath, throwIfCancelled,
} from './shared.js';
import { language, t } from '../../locales/i18n.js';

// ═══════════════════════════════════════════════════════
// Gestor de Puntos de Restauración de Windows
//
// Permite auditar y crear puntos de restauración de Windows
// antes de aplicar modificaciones mayores al sistema.
// ═══════════════════════════════════════════════════════

const RESTORE_POINT_TYPES = {
  0: 'APPLICATION_INSTALL',
  1: 'APPLICATION_UNINSTALL',
  10: 'DEVICE_DRIVER_INSTALL',
  12: 'MODIFY_SETTINGS',
  13: 'CANCELLED_OPERATION',
};

/**
 * Parsea la salida JSON de Get-ComputerRestorePoint.
 */
export function parseRestorePointsJson(rawJson) {
  if (!rawJson || typeof rawJson !== 'string') return [];
  const trimmed = rawJson.trim();
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : [parsed];

    return list
      .filter((item) => item && (item.SequenceNumber !== undefined || item.Description))
      .map((item) => {
        let dateStr = item.CreationTime || '';
        // PowerShell puede devolver fechas en formato /Date(1234567890)/ o string ISO/locale
        if (typeof dateStr === 'string' && dateStr.startsWith('/Date(')) {
          const match = dateStr.match(/\/Date\((\d+)(?:[+-]\d+)?\)\//);
          if (match) {
            dateStr = new Date(Number(match[1])).toLocaleString(language());
          }
        }

        const typeNum = Number(item.RestorePointType);
        const typeName = RESTORE_POINT_TYPES[typeNum] || `TYPE_${typeNum || 'UNKNOWN'}`;

        return {
          sequenceNumber: item.SequenceNumber ?? 0,
          description: String(item.Description || t('Sin descripción')).trim(),
          creationTime: dateStr,
          type: typeName,
          eventType: item.EventType ?? 100, // 100 = BEGIN_SYSTEM_CHANGE
        };
      })
      .sort((a, b) => b.sequenceNumber - a.sequenceNumber);
  } catch {
    return [];
  }
}

/**
 * Valida la descripción para un nuevo punto de restauración.
 * Solo permite caracteres alfanuméricos, espacios, guiones y puntos (longitud 3-100).
 */
export function validateRestoreDescription(desc) {
  if (typeof desc !== 'string') {
    const err = new Error(t('La descripción debe ser un texto.'));
    err.statusCode = 400;
    throw err;
  }
  const trimmed = desc.trim();
  if (trimmed.length < 3 || trimmed.length > 100) {
    const err = new Error(t('La descripción debe tener entre 3 y 100 caracteres.'));
    err.statusCode = 400;
    throw err;
  }
  if (!/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜ\s_\-.:]+$/.test(trimmed)) {
    const err = new Error(t('La descripción contiene caracteres no permitidos.'));
    err.statusCode = 400;
    throw err;
  }
  return trimmed;
}

// Incluye el tiempo para responder al permiso de administrador.
export const RESTORE_TIMEOUT_MS = 5 * 60000;

/**
 * Consulta la lista de puntos de restauración existentes en Windows.
 */
export async function getRestorePoints() {
  const { stdout, stderr, code } = await spawnCapture('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    'Get-ComputerRestorePoint | Select-Object SequenceNumber, Description, CreationTime, RestorePointType, EventType | ConvertTo-Json -Compress',
  ], 10000);

  const points = parseRestorePointsJson(stdout);
  // Sin puntos no escribe nada y sale con 0; sin permisos escribe en stderr.
  if (code !== 0 || (points.length === 0 && (stdout.trim() || stderr.trim()))) {
    return { ok: false, points: [], error: t('Windows no dejó leer los puntos de restauración; suele pedir permisos de administrador. {stderr}', { stderr: stderr.trim().slice(0, 200) }).trim() };
  }
  return { ok: true, points };
}

// La crea una PowerShell elevada, de la que solo vuelve el codigo de salida.
const RECENT = 10;
const DENIED = 12;

/** La orden, entre comillas dobles: no puede llevarlas dentro. */
const checkpoint = (description) => [
  "$ErrorActionPreference = 'Stop'", "$ProgressPreference = 'SilentlyContinue'",
  // Con un punto de menos de 24 horas Windows no crea otro: solo avisa.
  `Checkpoint-Computer -Description '${description}' -RestorePointType MODIFY_SETTINGS -WarningVariable recent -WarningAction SilentlyContinue`,
  `if ($recent) { exit ${RECENT} }`,
].join('; ');

/** Si Windows tiene encendida la protección del sistema. Se puede leer sin administrador. */
export const isProtectionOn = async () => (
  await queryRegistryValue('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore', 'RPSessionInterval')) === 1;

/**
 * Crea un punto de restauración. Sin administrador, Windows pide permiso solo para esto.
 * `recent`: ya había uno de menos de 24 horas y Windows no crea otro.
 */
export async function createRestorePoint(rawDescription) {
  const description = validateRestoreDescription(rawDescription);
  if (!(await isProtectionOn())) {
    return { ok: false, error: t('La protección del sistema está apagada en Windows. Enciéndela en Propiedades del sistema > Protección del sistema.') };
  }
  const options = '-NoProfile -NonInteractive -Command';
  const command = await isAdminWindows()
    ? checkpoint(description)
    : `try { $p = Start-Process '${systemPath('powershell.exe')}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '${options} "${checkpoint(description).replaceAll("'", "''")}"' -ErrorAction Stop } catch { exit ${DENIED} }; exit $p.ExitCode`;
  const { stderr, code, timedOut } = await spawnCapture('powershell.exe', [...options.split(' '), command], RESTORE_TIMEOUT_MS);
  if (code === 0) return { ok: true, description };
  if (code === RECENT) return { ok: false, recent: true, error: t('Ya hay un punto de restauración de las últimas 24 horas, y Windows no crea otro hasta que pasen.') };
  if (code === DENIED) return { ok: false, error: t('Windows no recibió el permiso de administrador para crear el punto de restauración.') };
  return { ok: false, error: t('No se pudo crear el punto de restauración: {errorMsg}', { errorMsg: timedOut ? t('Windows no respondió a tiempo') : stderr.trim().slice(0, 200) || t('error {code} de Windows', { code }) }) };
}

/** Antes de aplicar cambios: sin punto de restauración no se sigue. */
export async function requireRestorePoint(onOutput) {
  onOutput(t('Creando un punto de restauración de Windows...'));
  const result = await createRestorePoint(t('OptiHelx - Antes de aplicar cambios'));
  throwIfCancelled();
  if (!result.ok && !result.recent) throw new Error(t('No se cambió nada. {error}', { error: result.error }));
  onOutput(result.ok ? t('Punto de restauración creado.') : result.error);
}
