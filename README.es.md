# OptiHelx

[English](README.md) · **Español**

OptiHelx es un conjunto de herramientas de mantenimiento y optimización para Windows. Tiene 17 módulos escritos en Node.js, perfiles de optimización en un clic, una CLI sin interfaz gráfica, telemetría de hardware en vivo, un Health Score, un gestor de puntos de restauración, una paleta de comandos (`Ctrl+K`) y un panel en React que corre como app de escritorio (Tauri v2) o en el navegador.

> Todo el procesamiento y el almacenamiento de reportes ocurre en tu equipo. No hay servicios en la nube ni telemetría propia. La aplicación sale a la red para buscar una versión nueva en GitHub al abrirse (se puede apagar en Configuración), para usar los gestores de paquetes oficiales y para medir tu conexión cuando escaneas Red. [PRIVACY.md](PRIVACY.md) (en inglés) enumera cada conexión.

## Módulos

| Módulo | Qué hace |
|---|---|
| Update Checker | Busca actualizaciones en winget (apps y drivers), pip, npm global y Chocolatey en paralelo. |
| Disk Cleanup | Escanea y limpia archivos temporales de más de 24 horas, la papelera de reciclaje del usuario actual, cachés de desarrollo (`uv`, `pnpm`, `cargo`) y de navegadores (Chrome, Edge, Firefox, Arc, Vivaldi, Opera). Los archivos antiguos de Descargas se envían a la Papelera, no se borran. |
| Startup Optimizer | Audita y deshabilita programas de inicio, servicios automáticos y tareas de inicio de sesión. Guarda un manifiesto para reactivarlos y admite `dryRun`. |
| RAM Optimizer | Muestra el consumo de memoria por proceso y clasifica los procesos por riesgo: seguro, riesgoso o crítico para el sistema. |
| Network Optimizer | Revisa conectividad, latencia, tamaño de la caché DNS y adaptadores de red. Permite purgar y volver a registrar. |
| Services Optimizer | Lista los servicios automáticos y separa los de Microsoft de los de terceros. Permite detener y deshabilitar los que elijas. |
| Power Optimizer | Muestra el plan de energía activo, la batería y el consumo estimado. Cambia de plan y registra el cambio para poder deshacerlo. |
| App Manager | Lista las aplicaciones instaladas con winget y las desinstala en silencio por lotes. |
| Privacy Optimizer | Audita y endurece las directivas de privacidad de Windows (telemetría, ID de publicidad, Cortana, sensores, diagnósticos). |
| Gaming Mode | Ajusta el sistema para juegos: HAGS, GameDVR, optimizaciones de pantalla completa, DirectStorage y prioridad de GPU. |
| System Integrity | Ejecuta verificaciones y reparaciones del almacén de componentes de Windows con SFC y DISM, con progreso en vivo. |
| Context Menu | Quita entradas residuales e innecesarias del menú contextual de Windows sin tocar las del sistema. |
| OEM Debloat | Detecta y desactiva software preinstalado de fabricantes (Dell, HP, Lenovo, ASUS, Acer) sin tocar controladores. |
| Search Indexer | Ajusta el servicio Windows Search y desactiva los resultados web y de Bing en el menú Inicio. |
| SSD Health & TRIM | Lee la salud SMART de las unidades físicas, verifica que TRIM esté activo y ejecuta `defrag.exe /O /C`. |
| GPU Shader Cache | Busca y purga las cachés de sombreadores de DirectX, NVIDIA, AMD e Intel, útil contra los tirones después de actualizar drivers. |
| Desarrollo | Muestra cuánto ocupa la caché de cada herramienta (npm, pnpm, Yarn, pip, uv, Cargo, Go, Gradle, NuGet, VS Code) y busca carpetas `target` de Rust y `node_modules` en los discos que elijas. Solo ofrece las que su proyecto puede rehacer, y eliges cuáles borrar. |

Todos los módulos siguen el mismo patrón:

- El escaneo lee el sistema y genera un reporte en Markdown, un JSON de conteos y un JSON de elementos seleccionables. No modifica nada.
- La acción toca solo lo que seleccionaste. Antes de cambiar algo, un diálogo muestra qué va a cambiar, separando lo que se puede deshacer de lo que no. Si cancelas, no se ejecuta nada. Los cambios de configuración quedan en un historial (`changes.json`) con su valor anterior, para poder deshacerlos.

## Funciones

- Cada operación corre como un trabajo del servidor. Sigue aunque cambies de pantalla o recargues, se ve en una barra de actividad desde cualquier vista, se puede cancelar y no se lanza dos veces por accidente. La ventana de Tauri pregunta antes de cerrarse si algo está cambiando Windows.
- Perfiles en un clic para escenarios frecuentes (Gaming, Oficina, Laptop y batería, Desarrollador). Cada perfil encadena varias acciones y admite `dryRun`.
- Una CLI sin interfaz (`server/cli.js`) ejecuta diagnósticos, limpieza, liberación de memoria en espera, TRIM y perfiles desde PowerShell o CMD.
- Telemetría de hardware en vivo: CPU (uso, núcleos, frecuencia, gráfico histórico), RAM (usada, libre, sparkline en vivo), espacio libre por unidad y adaptadores de red activos con IP local y nombre del equipo.
- La pantalla Configuración muestra la versión instalada, busca actualizaciones (un clic instala la versión nueva, y si no abre vuelve la anterior), cambia el tema (oscuro, claro o el de Windows), permite empezar los perfiles y Optimizar Todo en modo simulación y restablece el orden del Dashboard.
- Una paleta de comandos (`Ctrl+K` / `Cmd+K`) lleva a cualquier módulo o vista, alterna el modo claro y oscuro y exporta reportes.
- Un Health Score de 0 a 100 califica el estado general del sistema, y Quick Optimize ejecuta en un clic los módulos más seguros.
- Large Files Hunter encuentra archivos pesados (umbral elegible de 100 MB a 5 GB, 250 MB por defecto) en tus carpetas o en los discos que elijas, y los abre en el Explorador de archivos.
- En Configuración eliges qué módulos aparecen en el menú y en el Dashboard.
- Un gestor de puntos de restauración crea y lista puntos de restauración de Windows. Windows permite como máximo un punto automático cada 24 horas.

## CLI

El backend incluye una CLI para ejecutar diagnósticos y mantenimiento desde la terminal:

```powershell
# Estado consolidado de todos los módulos
node server/cli.js status

# Health Score y acciones recomendadas
node server/cli.js health

# Listar los perfiles disponibles
node server/cli.js profiles

# Simular el perfil Gaming sin cambiar nada
node server/cli.js profile gaming --dry-run

# Aplicar el perfil Gaming
node server/cli.js profile gaming

# Escanear un módulo y guardar su reporte (no cambia nada)
node server/cli.js scan privacy

# Limpiar archivos temporales
node server/cli.js clean

# Liberar memoria en espera (no cierra programas)
node server/cli.js ram

# Ejecutar TRIM en los SSD
node server/cli.js trim

# Purgar la caché de sombreadores de la GPU
node server/cli.js shaders
```

## Estructura del proyecto

```
OptiHelx/
├── server/
│   ├── server.js            # Express: rutas, seguridad, rate limiting
│   ├── cli.js               # CLI sin interfaz
│   ├── lib/                 # Lógica de los 17 módulos, en Node.js
│   │   ├── shared.js        # Whitelist de módulos, validadores, helpers de spawn, historial
│   │   ├── jobs.js          # Operaciones en curso: avance, cancelación, exclusión
│   │   ├── changes.js       # Deshacer cambios aplicados
│   │   ├── status.js        # Estado consolidado
│   │   ├── profiles.js      # Perfiles de optimización
│   │   ├── smartdisk.js     # Módulo SMART y TRIM
│   │   ├── shadercache.js   # Módulo de caché de sombreadores de GPU
│   │   ├── devspace.js      # Módulo Desarrollo: cachés y compilados de proyectos
│   │   └── <modulo>.js      # Un archivo por módulo: escaneo + acción
│   └── tests/               # Pruebas unitarias y de integración
├── frontend/                # React + Vite
│   ├── src/modules.js       # Registro declarativo de los 17 módulos
│   ├── src/lib/jobs.js      # Espejo de los trabajos del servidor, por un único stream
│   ├── src/styles/tokens.css# Tokens de diseño (color, espaciado, tipografía)
│   └── src/components/      # Componentes de la interfaz
├── src-tauri/               # App de escritorio Tauri v2 (empaqueta node.exe y el servidor)
├── scripts/                 # Tareas programadas: llaman a la CLI, así la app puede estar cerrada
└── <modulo>/reports/        # Reportes, conteos, elementos, logs e historial de cambios
```

## Requisitos

- Windows 10 u 11 (64-bit)
- [Node.js 20+](https://nodejs.org/) y `npm >= 9`
- Para la app de escritorio: el toolchain de Rust
- Opcionales según el módulo: `winget`, `pip`, `npm`, `choco`. Los que falten se omiten sin error.

## Inicio rápido: app de escritorio

Clonar e instalar:

```powershell
git clone https://github.com/helx-systems/OptiHelx.git
cd OptiHelx
npm ci                     # herramientas de Tauri
npm ci --prefix server     # el instalador incluye estas dependencias
npm ci --prefix frontend
```

La app usa Tauri v2 e incluye su propio Node. Copia un `node.exe` en `resources/node/` una vez y luego:

```powershell
npm start                  # modo desarrollo
npm run tauri:build        # genera el instalador NSIS
node tools/update-manifest.mjs  # escribe update.json al lado
```

Las versiones publicadas las compila el [workflow Installer](.github/workflows/installer.yml) a partir de la etiqueta, no el equipo de nadie. Sube los dos archivos al GitHub Release, con la etiqueta `v<versión>`. La app lee `update.json` del último release para saber si hay una versión nueva y para comprobar la descarga.

## Inicio rápido: modo servidor web

Para correr solo el backend y abrir el panel en el navegador (`http://localhost:5173` en desarrollo o `http://localhost:3001` con el build estático):

```powershell
# Terminal 1: backend
cd server
npm start

# Terminal 2: frontend en modo desarrollo
cd frontend
npm run dev
```

## Política de firma de código

El instalador todavía no está firmado, así que Windows SmartScreen puede avisar. Su SHA-256 está en el `update.json` de cada versión. Planeamos solicitar la firma a [SignPath Foundation](https://signpath.org), que firma gratis proyectos de código abierto. Quién compila, revisa y aprueba está en la [política en inglés](README.md#code-signing-policy).

## Seguridad

1. El servidor Express escucha solo en `127.0.0.1`, así que otras máquinas de la LAN o de internet no pueden alcanzarlo.
2. Los comandos se ejecutan con `spawn()`, arrays de argumentos y sin shell, incluidas las actualizaciones de npm. Los nombres de paquetes npm se validan antes de usarlos.
3. Solo pueden ejecutarse los 17 módulos registrados en `MODULES`. Cualquier otro nombre de módulo recibe un HTTP 404.
4. Todo borrado en disco resuelve la ruta con `realpath` y verifica que quede dentro de una carpeta permitida (`%TEMP%`, cachés y similares).
5. Las acciones de los módulos, los perfiles y Quick Optimize aceptan el flag `dryRun`, que muestra qué cambiaría sin cambiarlo. La app siempre lo corre primero y te pide confirmar el resultado; la línea de comandos aplica directamente, salvo con `--dry-run`. Deshacer un cambio, activar o desactivar una tarea programada, reprogramarla y borrar un registro no tienen simulación.
6. Los cambios reversibles guardan su valor anterior en `changes.json` y se pueden deshacer uno por uno. Los archivos borrados, las aplicaciones desinstaladas, las actualizaciones y los procesos cerrados no se pueden deshacer; crea un punto de restauración antes de cambios grandes. Los cambios anotados por versiones anteriores se siguen pudiendo deshacer, también los de módulos que quitó la 1.6.0 (salvo el bloqueo de anuncios: Historial explica cómo limpiar el archivo hosts).
7. Los endpoints usan `express-rate-limit` y los headers de seguridad de `helmet`.
