// Writes update.json, the release asset the app reads to find a newer version.
//   node tools/update-manifest.mjs [folder with the installer]
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'src-tauri/target/release/bundle/nsis';
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));
const installer = readFileSync(join(dir, `OptiHelx_${version}_x64-setup.exe`));
const manifest = { version, sha256: createHash('sha256').update(installer).digest('hex'), size: installer.length };
writeFileSync(join(dir, 'update.json'), `${JSON.stringify(manifest)}\n`);
console.log(manifest);
