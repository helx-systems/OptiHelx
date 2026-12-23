// Reemplaza child_process.spawn antes de importar lib/: ningun comando llega a Windows.
// `respond(cmd, args)` devuelve { code, stdout, stderr }; `calls` guarda lo que se pidio.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';

export const calls = [];
let respond = () => ({});

export function fakeWindows(fn = () => ({})) {
  calls.length = 0;
  respond = fn;
}

createRequire(import.meta.url)('child_process').spawn = (cmd, args = []) => {
  calls.push([cmd, ...args].join(' '));
  const { code = 0, stdout = '', stderr = '' } = respond(cmd, args) ?? {};
  const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
  setImmediate(() => {
    if (stdout) proc.stdout.emit('data', stdout);
    if (stderr) proc.stderr.emit('data', stderr);
    proc.emit('close', code);
  });
  return proc;
};
syncBuiltinESMExports();
