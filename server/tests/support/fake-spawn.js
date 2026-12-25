// Reemplaza child_process.spawn antes de importar lib/: ningun comando llega a Windows.
// `respond(cmd, args)` devuelve { code, stdout, stderr }, o { hang: true } si nunca termina; `calls` guarda lo que se pidio.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';

// Con el Windows de verdad, la app lanzaria rutas completas: aqui cada comando queda con el nombre que se pidio.
if (existsSync(`${process.env.WINDIR}\\System32\\reg.exe`)) process.env.WINDIR = 'C:\\sin-windows';

export const calls = [];
let respond = () => ({});

export function fakeWindows(fn = () => ({})) {
  calls.length = 0;
  respond = fn;
}

/** `sc qc` como lo imprime un Windows en español: solo cambian las etiquetas. */
export const scQc = (name, displayName = name, start = '2   AUTO_START', path = '"C:\\Program Files\\Vendor\\svc.exe" --puerto:80') => [
  '[SC] QueryServiceConfig CORRECTO', '',
  `NOMBRE_SERVICIO: ${name}`,
  '        TIPO               : 10  WIN32_OWN_PROCESS ',
  `        TIPO_INICIO        : ${start}`,
  '        CONTROL_ERROR      : 1   NORMAL',
  `        NOMBRE_RUTA_BINARIO: ${path}`,
  '        GRUPO_ORDEN_CARGA  : ',
  '        ETIQUETA           : 0',
  `        NOMBRE_MOSTRAR     : ${displayName}`,
  '        DEPENDENCIAS       : ',
  '        NOMBRE_INICIO_SERVICIO: LocalSystem', '',
].join('\r\n');

createRequire(import.meta.url)('child_process').spawn = (cmd, args = [], opts = {}) => {
  calls.push([cmd, ...args].join(' '));
  const { code = 0, stdout = '', stderr = '', hang = false } = respond(cmd, args, opts) ?? {};
  const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {}, pid: hang ? 999999 : undefined });
  if (hang) return proc;
  setImmediate(() => {
    if (stdout) proc.stdout.emit('data', stdout);
    if (stderr) proc.stderr.emit('data', stderr);
    proc.emit('close', code);
  });
  return proc;
};
syncBuiltinESMExports();
