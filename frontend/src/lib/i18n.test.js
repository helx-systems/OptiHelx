import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'espree';
import { pickLanguage, t } from './i18n.js';

const SRC = join(import.meta.dirname, '..');
const LOCALES = join(SRC, '../../locales');
const files = readdirSync(SRC, { recursive: true }).filter((f) => /\.jsx?$/.test(f) && !/\.test\.js$/.test(f));

// Lo que se ve igual en todos los idiomas.
const SAME = /^(OptiHelx|Ctrl\+K|(> \d+ )?[GMK]B|GHz|DNS|GPU|winget|pip|npm global|Chocolatey|Enter|Tab|Escape|ESC|AbortError|\[ERROR\]|DirectX, Vulkan, NVIDIA, AMD|\(prefers-color-scheme: dark\))$/;
const TEXT_ATTRS = ['title', 'aria-label', 'placeholder', 'label', 'hint', 'homeHint', 'unit', 'alt'];
const TEXT_FIELDS = ['label', 'hint', 'title', 'desc', 'name', 'blurb', 'description', 'section', 'bulkLabel'];
const CODE_ATTRS = ['className', 'style', 'id', 'd', 'icon', 'key', 'to', 'path', 'type', 'role'];
const hasWord = (s) => /\p{L}{2,}/u.test(s) && !SAME.test(s.trim());
const CSS = /\dpx|var\(--|minmax\(|gradient\(|^(btn|badge|spin) |\b(ease|solid)\b/;
// En una constante no se sabe si se muestra: se juzga por la forma. Tildes, o una frase, o una palabra con mayuscula.
const looksShown = (s) => !CSS.test(s) && hasWord(s) && (/[áéíóúñ¿¡…]/i.test(s) || /\p{L}{2,}[,.:]? [\p{L}&(]{2,}/u.test(s) || /^\p{Lu}\p{Ll}{2,}[.:]?$/u.test(s));

/** Textos que se muestran sin pasar por t(), y claves que se le piden a t(). */
export function readTexts(code) {
  const loose = [];
  const keys = [];
  const text = (node) => (node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null);
  (function visit(node, parent) {
    if (!node || typeof node.type !== 'string' || node.type.startsWith('Import')) return;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 't') {
      const key = text(node.arguments[0]);
      if (key === null) loose.push(`${node.loc.start.line}: t() necesita un texto literal`);
      else {
        const given = node.arguments[1]?.properties?.map((p) => p.key.name) ?? [];
        keys.push({ key, given, line: node.loc.start.line });
      }
      node.arguments.slice(1).forEach((a) => visit(a, node));
      return;
    }
    if (node.type === 'CallExpression' && node.callee.object?.name === 'console') return;
    if (node.type === 'JSXAttribute' && CODE_ATTRS.includes(node.name.name)) return;
    const value = node.type === 'JSXText' ? node.value : node.type === 'TemplateLiteral' ? node.quasis.map((x) => x.value.cooked).join('0') : text(node);
    const sentence = node.type === 'TemplateLiteral' && !CSS.test(value) && !/^[<\w]+ ?\[?\w+[-=]/.test(value) && / \p{Ll}{3,}|\p{L}{3,} /u.test(value);
    const shown = node.type === 'JSXText' || sentence || (parent?.type === 'Property' && parent.value === node && TEXT_FIELDS.includes(parent.key.name)) || (parent?.type === 'JSXAttribute' && TEXT_ATTRS.includes(parent.name.name));
    if (value !== null && (shown ? hasWord(value) : looksShown(value))) loose.push(`${node.loc.start.line}: ${value.trim()}`);
    for (const [k, v] of Object.entries(node)) {
      if (k !== 'loc') [v].flat().forEach((child) => child && typeof child === 'object' && visit(child, node));
    }
  })(parse(code, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true }, loc: true }), null);
  return { loose, keys };
}

const holes = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
const all = files.map((file) => ({ file, ...readTexts(readFileSync(join(SRC, file), 'utf-8')) }));

describe('idiomas', () => {
  it('el buscador de textos ve lo que se escapa y deja pasar lo traducido', () => {
    const { loose, keys } = readTexts("const a = <p title='Hola'>Hola {x}</p>; const b = 'Sin conexión'; const c = `${n} archivos`; const d = t('Bien {n}', { n }); const e = { color: '1px solid red' }; t(x);");
    assert.equal(loose.length, 5, loose.join('\n'));
    assert.deepEqual(keys.map(({ key, given }) => [key, given]), [['Bien {n}', ['n']]]);
  });

  it('ningun texto llega a la pantalla sin pasar por t()', () => {
    assert.deepEqual(all.flatMap(({ file, loose }) => loose.map((l) => `${file}:${l}`)), []);
  });

  it('cada hueco de un texto recibe su valor', () => {
    assert.deepEqual(all.flatMap(({ file, keys }) => keys.filter(({ key, given }) => String(holes(key)) !== String([...given].sort())).map(({ key, line }) => `${file}:${line}: ${key}`)), []);
  });

  for (const name of readdirSync(LOCALES)) {
    it(`${name} traduce todos los textos, con los mismos huecos`, () => {
      const dict = JSON.parse(readFileSync(join(LOCALES, name), 'utf-8'));
      const used = new Set(all.flatMap(({ keys }) => keys.map(({ key }) => key)));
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
