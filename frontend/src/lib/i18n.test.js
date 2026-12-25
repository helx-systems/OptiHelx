import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'espree';
import { pickLanguage, t } from '../../../locales/i18n.js';

const SRC = join(import.meta.dirname, '..');
const ROOT = join(SRC, '../..');
const LOCALES = join(ROOT, 'locales');
const files = readdirSync(SRC, { recursive: true }).filter((f) => /\.jsx?$/.test(f) && !/\.test\.js$/.test(f)).map((f) => join(SRC, f));
const serverFiles = ['server.js', 'cli.js', ...readdirSync(join(ROOT, 'server/lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`)].map((f) => join(ROOT, 'server', f));
const scripts = readdirSync(join(ROOT, 'scripts')).filter((f) => f.endsWith('.ps1')).map((f) => join(ROOT, 'scripts', f));

// Estados que se guardan como codigo y se traducen al mostrarlos: t(dismStatus).
const CODES = ['SALUDABLE', 'REPARABLE', 'CORRUPTO', 'INTEGRO', 'ARCHIVOS_CORRUPTOS', 'OMITIDO', 'DESCONOCIDO', 'sin revisar'];

// Lo que anotaron en el diario los modulos que se unieron a otro: el historial se sigue traduciendo.
const OLD_CHANGES = ['Optimizar {name} ({value}={optimizedValue})', 'Configurar servicio OEM {svc} a inicio {targetMode}', 'Purgar {name} ({path})', 'Bloquear Indexación de Archivos de Red No Cacheados'];

// Lo que se ve igual en todos los idiomas.
const SAME = /^(OptiHelx|Ctrl\+K|(> \d+ )?[GMK]B|GHz|DNS|GPU|winget|pip|npm global|Chocolatey|Enter|Tab|Escape|ESC|AbortError|\[ERROR\]|DirectX, Vulkan, NVIDIA, AMD|\(prefers-color-scheme: dark\))$/;
const TEXT_ATTRS = ['title', 'aria-label', 'placeholder', 'label', 'hint', 'homeHint', 'unit', 'alt'];
const TEXT_FIELDS = ['label', 'hint', 'title', 'desc', 'name', 'blurb', 'description', 'section', 'bulkLabel'];
const CODE_ATTRS = ['className', 'style', 'id', 'd', 'icon', 'key', 'to', 'path', 'type', 'role'];
const hasWord = (s) => /\p{L}{2,}/u.test(s) && !SAME.test(s.trim());
const CSS = /\dpx|var\(--|minmax\(|gradient\(|^(btn|badge|spin) |\b(ease|solid)\b/;
// En una constante no se sabe si se muestra: se juzga por la forma. Tildes, o una frase, o una palabra con mayuscula.
const looksShown = (s) => !CSS.test(s) && hasWord(s) && (/[áéíóúñ¿¡…]/i.test(s) || /\p{L}{2,}[,.:]? (?:[\p{L}&(]{2,}|\p{L} )/u.test(s) || /^\p{Lu}\p{Ll}{2,}[.:]?$/u.test(s));

// En el servidor casi todo es codigo, rutas y salidas de Windows: solo delata el español.
const looksSpanish = (s) => /[áéíóúñ¿¡]/i.test(s) || /(^|[^\p{L}\\-])(de|la|el|los|las|sin|con|para|por|se|no hay|ya|del|en|un|una|su|y|al)($|[^\p{L}])/iu.test(s);
// Lo que el servidor entrega para mostrar, aunque no lleve ni tilde ni articulo: '20% reservado (20)'.
const SERVER_FIELDS = /^(desc|hint|label|title|note|\w+Label)$/;
const PAGES = /[ÇüâäàåçêëèïîìÄÅ]{8}|€\uFFFD|ErrorActionPreference|\$src = @"/;

/** Textos que se muestran sin pasar por t(), y claves que se le piden a t(). */
export function readTexts(code, server = false, cli = false) {
  const loose = [];
  const keys = [];
  const text = (node) => (node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null);
  (function visit(node, parent) {
    if (!node || typeof node.type !== 'string' || node.type.startsWith('Import')) return;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 't') {
      const key = text(node.arguments[0]);
      if (key === null) { if (!/^(savedKey|dismStatus|sfcStatus|status\.integrity\.(dism|sfc)Status \|\| 'sin revisar'|d\.(dism|sfc)Status \|\| 'DESCONOCIDO')$/.test(code.slice(...node.arguments[0].range))) loose.push(`${node.loc.start.line}: t() necesita un texto literal`); }
      else {
        const given = node.arguments[1]?.properties?.map((p) => p.key.name) ?? [];
        keys.push({ key, given, line: node.loc.start.line });
      }
      node.arguments.slice(1).forEach((a) => visit(a, node));
      return;
    }
    // La consola es para quien programa, salvo en la CLI. Lo que ya pasa por t() se traduce siempre.
    if (!cli && node.type === 'CallExpression' && node.callee.object?.name === 'console') {
      const before = loose.length;
      node.arguments.forEach((a) => visit(a, node));
      loose.length = before;
      return;
    }
    if (server && ((node.type === 'BinaryExpression' && /[!=]==/.test(node.operator)) || (node.type === 'Property' && parent?.type === 'ObjectExpression' && node.key.type === 'Literal' && /^(Ready|Running|Disabled)$/.test(node.value.value)))) return;
    if (server && node.type === 'CallExpression' && ['includes', 'test', 'startsWith'].includes(node.callee.property?.name)) { visit(node.callee.object, node); return; }
    if (parent?.type === 'Property' && parent.key === node) return;
    if (node.type === 'JSXAttribute' && CODE_ATTRS.includes(node.name.name)) return;
    const value = node.type === 'JSXText' ? node.value : node.type === 'TemplateLiteral' ? node.quasis.map((x) => x.value.cooked).join('0') : text(node);
    const sentence = node.type === 'TemplateLiteral' && !CSS.test(value) && !/^[<\w]+ ?\[?\w+[-=]/.test(value) && / \p{Ll}{3,}|\p{L}{3,} |(^|[ (])\p{Lu}\p{Ll}{2,}[ :.,)]/u.test(value);
    const shown = node.type === 'JSXText' || sentence || (parent?.type === 'Property' && parent.value === node && TEXT_FIELDS.includes(parent.key.name)) || (parent?.type === 'JSXAttribute' && TEXT_ATTRS.includes(parent.name.name));
    const served = parent?.type === 'Property' && parent.value === node && SERVER_FIELDS.test(parent.key.name);
    if (value !== null && server) { if (((served && hasWord(value)) || looksSpanish(value)) && !PAGES.test(value)) loose.push(`${node.loc.start.line}: ${value.trim()}`); }
    else if (value !== null && (shown ? hasWord(value) : looksShown(value))) loose.push(`${node.loc.start.line}: ${value.trim()}`);
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'loc' && k !== 'range') [v].flat().forEach((child) => child && typeof child === 'object' && visit(child, node));
    }
  })(parse(code, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, loc: true, range: true }), null);
  return { loose, keys };
}

const holes = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
const read = (file) => readFileSync(file, 'utf-8');
/** T 'texto' @{ hueco = valor } */
const readScript = (code) => ({ loose: [], keys: [...code.matchAll(/\bT '([^']+)'(?: @\{([^\n]*)\})?/g)].map(([, key, values = '']) => ({ key, given: holes(key).filter((h) => new RegExp(`\\b${h} = `).test(values)), line: 0 })) });
const all = [
  ...files.map((file) => ({ file, ...readTexts(read(file)) })),
  ...serverFiles.map((file) => ({ file, ...readTexts(read(file), true, file.endsWith('cli.js')) })),
  ...scripts.map((file) => ({ file, ...readScript(read(file)) })),
];

describe('idiomas', () => {
  it('el buscador de textos ve lo que se escapa y deja pasar lo traducido', () => {
    const { loose, keys } = readTexts("const a = <p title='Hola'>Hola {x}</p>; const b = 'Sin conexión'; const c = `${n} archivos`; const d = t('Bien {n}', { n }); const e = { color: '1px solid red' }; t(x);");
    assert.equal(loose.length, 5, loose.join('\n'));
    assert.deepEqual(keys.map(({ key, given }) => [key, given]), [['Bien {n}', ['n']]]);
  });

  it('delata el rotulo de un hueco, y lo que el servidor entrega para mostrar', () => {
    assert.deepEqual(readTexts('const a = `${x} (Estado: ${y})`; const b = `${x} · Actual: ${y}`; const c = `Tarea_${x}`;').loose, ['1: 0 (Estado: 0)', '1: 0 · Actual: 0']);
    assert.deepEqual(readTexts("const a = { defaultLabel: '20% reservado (20)', type: 'REG_DWORD' }; estado = 'En CA'; run('choco', ['-y']);", true).loose, ['1: 20% reservado (20)', '1: En CA']);
  });

  it('en el servidor delata el español suelto, no el codigo ni lo que compara', () => {
    const { loose } = readTexts("log('Limpieza de disco'); const a = { name: 'Papelera vacía' }; run('sfc', ['/scannow']); x.includes('daños en'); y === 'se fue'; log(t('Borrado de caché'));", true);
    assert.deepEqual(loose, ['1: Limpieza de disco', '1: Papelera vacía']);
    const log = "console.log('Limpieza de disco'); console.log(t('Listo'));";
    assert.deepEqual([readTexts(log, true).loose, readTexts(log, true).keys.length], [[], 1]);
    assert.equal(readTexts(log, true, true).loose.length, 1);
  });

  it('ningun texto llega a la pantalla sin pasar por t()', () => {
    assert.deepEqual(all.flatMap(({ file, loose }) => loose.map((l) => `${file}:${l}`)), []);
  });

  it('cada hueco de un texto recibe su valor', () => {
    assert.deepEqual(all.flatMap(({ file, keys }) => keys.filter(({ key, given }) => String(holes(key)) !== String([...given].sort())).map(({ key, line }) => `${file}:${line}: ${key}`)), []);
  });

  for (const name of readdirSync(LOCALES).filter((f) => f.endsWith('.json'))) {
    it(`${name} traduce todos los textos, con los mismos huecos`, () => {
      const dict = JSON.parse(readFileSync(join(LOCALES, name), 'utf-8'));
      const used = new Set([...CODES, ...OLD_CHANGES, ...all.flatMap(({ keys }) => keys.map(({ key }) => key))]);
      assert.deepEqual([...used].filter((key) => !dict[key]), [], 'sin traducir');
      assert.deepEqual(Object.keys(dict).filter((key) => !used.has(key)), [], 'ya no se usan');
      assert.deepEqual([...used].filter((key) => String(holes(key)) !== String(holes(dict[key]))), [], 'huecos distintos');
    });
  }

  it('sin traduccion se ve el texto en español, con sus valores', () => {
    assert.equal(t('No existe {n} de {total}', { n: 0, total: 3 }), 'No existe 0 de 3');
    assert.equal(t('Queda {n}', {}), 'Queda {n}');
  });

  it('elige el guardado, luego el de Windows, y si no hay ninguno, inglés', () => {
    const has = ['es', 'en', 'pt'];
    assert.equal(pickLanguage('pt', ['es-CO'], has), 'pt');
    assert.equal(pickLanguage('xx', ['es-CO', 'en'], has), 'es');
    assert.equal(pickLanguage(null, ['fr-FR', 'pt-BR'], has), 'pt');
    assert.equal(pickLanguage(null, ['fr-FR'], has), 'en');
  });
});
