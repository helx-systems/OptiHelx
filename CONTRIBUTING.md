# Guía de Contribución — Optimizador

Gracias por tu interés en contribuir al Optimizador de Windows.

## 1. Principios de Arquitectura & Código

- **Lazy Senior Dev Mode (Ponytail & YAGNI)**: No agregues abstracciones innecesarias ni dependencias nuevas si la librería estándar o el lenguaje nativo ya lo resuelven.
- **Node.js Nativo**: Toda la lógica de optimización vive en módulos de Node.js en `server/lib/`. No se permiten llamadas directas a scripts PowerShell externos no autorizados.
- **Seguridad Primero**:
  - `spawn()` siempre con `shell: false` y argumentos como array.
  - Validación rigurosa de entradas y rutas con whitelist.
  - Comandos destructivos requieren confirmación y deben soportar simulación (`dryRun`).
  - Registro de cambios reversibles en el diario (`changes.js`).

## 2. Configuración del Entorno de Desarrollo

Requisitos:
- Node.js >= 20 (recomendado 22 LTS)
- Windows 10/11
- npm >= 9

Instalación:
```bash
# 1. Instalar dependencias reproducibles desde lockfile
npm ci
npm --prefix server ci
npm --prefix frontend ci

# 2. Ejecutar frontend en modo desarrollo
npm run dev --prefix frontend

# 3. Ejecutar servidor backend
npm start --prefix server
```

## 3. Ejecución de Pruebas

Antes de enviar un Pull Request, ejecuta la suite de tests unitarios:
```bash
npm test
```

## 4. Convenciones de Commits y PRs

- Mensajes de commit directos, descriptivos y en español o inglés técnico sin emojis.
- Explicar el problema de raíz resuelto antes del diff.
- Si agregas un módulo nuevo, debe incluir su archivo de pruebas en `server/tests/<modulo>.test.js`.

## 5. Idiomas

El texto en español es la clave y vive en el código: `t('Escanear módulo')`, o con valores `t('{n} de {total}', { n, total })`. Vale igual en la interfaz, en el servidor y en los avisos de `scripts/` (`T 'texto {hueco}' @{ hueco = $valor }`). Lo que falte en un idioma se ve en español.

- **Agregar un idioma**: copia `locales/en.json` a `locales/<código>.json` (`fr`, `de`…), traduce los valores y deja las claves y los huecos `{así}` como están. No hay que registrarlo en ningún otro sitio: aparece solo en Configuración.
- **Agregar o cambiar un texto**: escríbelo en español dentro de `t()` y añade su traducción a cada archivo de `locales/`.
- **En el servidor**, una constante de módulo con `t()` se quedaría en el idioma del arranque: usa un getter, `get name() { return t('…'); }`.
- **Lo que se guarda en disco** queda en el idioma en que se escribió y se traduce al leerlo, en `server/lib/language.js`. Si un escaneo guarda un campo nuevo con `t()`, añádelo a `APP_TEXTS`: `saved-language.test.js` falla si falta.
- No se traduce lo que se compara, se guarda como código o sale de Windows.

`npm test --prefix frontend` falla si un texto no pasa por `t()`, si falta o sobra una traducción, o si no coinciden los huecos.
