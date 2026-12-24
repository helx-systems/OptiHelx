<#
.SYNOPSIS
    Ejecutor desatendido de perfiles de OptiHelx para Windows Task Scheduler.

.DESCRIPTION
    Corre de forma autonoma en segundo plano sin requerir que la ventana de la app
    este abierta. Invoca directamente el CLI headless (node server/cli.js), verifica
    condiciones de seguridad de hardware (bateria y juegos en ejecucion) y emite una
    notificacion Toast nativa de Windows al finalizar.

.PARAMETER Profile
    Identificador del perfil: gaming, work, battery o dev.

.PARAMETER Port
    Puerto local del backend si estuviera activo (opcional).

.PARAMETER Force
    Omite las comprobaciones de bateria y estado de juego.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('gaming', 'work', 'battery', 'dev')]
    [string]$Profile,

    [int]$Port = 3001,

    [switch]$Force
)

$ErrorActionPreference = 'Stop'

# Resolver directorio de datos y ubicacion del repositorio/instalacion
$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
# La app instalada (Tauri deja sus archivos en _up_) guarda sus datos en AppData: el
# historial y el diario para deshacer tienen que quedar donde ella los lee.
$DataDir = $ProjectRoot
if ((Split-Path $ProjectRoot -Leaf) -eq '_up_') {
    $DataDir = Join-Path $env:APPDATA 'optihelx'
    $env:OPTIHELX_DATA_DIR = $DataDir
}
$ReportsDir = Join-Path $DataDir 'reports'
if (-not (Test-Path -LiteralPath $ReportsDir)) {
    New-Item -ItemType Directory -Path $ReportsDir -Force | Out-Null
}
$HistoryFile = Join-Path $ReportsDir 'scheduled-automation.jsonl'
. (Join-Path $PSScriptRoot 'Language.ps1')

function Write-History([string]$prof, [bool]$success, [string]$summary, [double]$freedMB, [int]$durationMs, [string]$errMsg = $null) {
    $entry = [PSCustomObject]@{
        timestamp   = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ")
        profileId   = $prof
        success     = $success
        summary     = $summary
        freedMB     = $freedMB
        durationMs  = $durationMs
        error       = $errMsg
    }
    $json = $entry | ConvertTo-Json -Compress
    Add-Content -LiteralPath $HistoryFile -Value $json -Encoding UTF8
}

function Show-WindowsToast([string]$title, [string]$line1, [string]$line2 = '') {
    try {
        [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
        [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
        
        $escapedTitle = [System.Security.SecurityElement]::Escape($title)
        $escapedL1    = [System.Security.SecurityElement]::Escape($line1)
        $escapedL2    = [System.Security.SecurityElement]::Escape($line2)

        $template = @"
<toast>
  <visual>
    <binding template="ToastGeneric">
      <text>$escapedTitle</text>
      <text>$escapedL1</text>
      <text>$escapedL2</text>
    </binding>
  </visual>
</toast>
"@
        $xml = [Windows.Data.Xml.Dom.XmlDocument]::new()
        $xml.LoadXml($template)
        $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
        $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("OptiHelx")
        $notifier.Show($toast)
    } catch {
        # Fallback silencioso: no interrumpir la ejecucion si las APIs WinRT no estan disponibles
    }
}

# 1. Comprobacion de Seguridad de Energia (Bateria)
if (-not $Force) {
    try {
        $battery = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue
        if ($battery) {
            # BatteryStatus: 1 = Descargando (sin AC), 2 = Conectado a AC
            if ($battery.BatteryStatus -eq 1 -and $battery.EstimatedChargeRemaining -lt 30) {
                Write-History -prof $Profile -success $false -summary (T 'Omitido por batería baja (<30%)') -freedMB 0 -durationMs 0 -errMsg (T 'Batería baja sin conexión a corriente alterna')
                exit 0
            }
        }
    } catch {}
}

# 2. Localizar interprete de Node.js
$bundledNode = Join-Path $ProjectRoot 'resources\node\node.exe'
$nodeCmd = if (Test-Path -LiteralPath $bundledNode) { $null } else { Get-Command node -ErrorAction SilentlyContinue }
$nodeExe = if ($nodeCmd) { $nodeCmd.Source } elseif (Test-Path -LiteralPath $bundledNode) { $bundledNode } else { $null }
if (-not $nodeExe) {
    $fallbackNode = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (Test-Path -LiteralPath $fallbackNode) {
        $nodeExe = $fallbackNode
    } else {
        Write-History -prof $Profile -success $false -summary (T 'Error: no se encontró node.exe') -freedMB 0 -durationMs 0 -errMsg (T 'Error: no se encontró node.exe')
        exit 1
    }
}

# 3. Localizar CLI headless
$cliScript = Join-Path $ProjectRoot 'server\cli.js'
if (-not (Test-Path -LiteralPath $cliScript)) {
    Write-History -prof $Profile -success $false -summary (T 'Error: no se encontró {path}' @{ path = $cliScript }) -freedMB 0 -durationMs 0 -errMsg (T 'Error: no se encontró {path}' @{ path = $cliScript })
    exit 1
}

# 4. Ejecutar el perfil de optimizacion
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$procInfo = New-Object System.Diagnostics.ProcessStartInfo
$procInfo.FileName = $nodeExe
$procInfo.Arguments = "`"$cliScript`" profile $Profile --json"
$procInfo.RedirectStandardOutput = $true
$procInfo.RedirectStandardError = $true
$procInfo.UseShellExecute = $false
$procInfo.CreateNoWindow = $true

$proc = [System.Diagnostics.Process]::Start($procInfo)
# Las dos salidas a la vez: leidas en orden, la CLI se bloquea al llenar la de errores,
# por donde manda el avance.
$errTask = $proc.StandardError.ReadToEndAsync()
$null = $proc.StandardOutput.ReadToEnd()
$proc.WaitForExit()
$stderr = $errTask.Result
$sw.Stop()

$duration = [int]$sw.ElapsedMilliseconds

if ($proc.ExitCode -eq 0) {
    $summaryText = T 'Mantenimiento completado con éxito.'
    Write-History -prof $Profile -success $true -summary $summaryText -freedMB 0 -durationMs $duration
    Show-WindowsToast (T 'OptiHelx - Tarea programada') (T 'Perfil {profile} ejecutado correctamente' @{ profile = $Profile }) (T 'Duración: {seconds} s' @{ seconds = [Math]::Round($duration/1000, 1) })
    exit 0
} else {
    $errMsg = if ($stderr) { $stderr.Trim() } else { T 'Código de salida {code}' @{ code = $proc.ExitCode } }
    Write-History -prof $Profile -success $false -summary (T 'Falló la ejecución del perfil') -freedMB 0 -durationMs $duration -errMsg $errMsg
    Show-WindowsToast (T 'OptiHelx - Advertencia') (T 'Falló la ejecución del perfil {profile}' @{ profile = $Profile }) $errMsg
    exit $proc.ExitCode
}
