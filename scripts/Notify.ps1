<#
.SYNOPSIS
    Ejecuta el escaneo de un modulo de OptiHelx y muestra el resumen.

.DESCRIPTION
    Un solo script para los 9 modulos, invocado por las tareas programadas de
    Windows. Antes existian 4 Notify-*.ps1 que reimplementaban la logica de su
    modulo y otros 5 que directamente no existian, asi que reprogramar una tarea
    fallaba con 500 en 7 de 9 modulos.

    No reimplementa nada: se lo pide a la app si esta abierta y, si no, a la CLI.

.PARAMETER Module
    Clave del modulo: updates, cleanup, startup, ram, network, services, power,
    apps o privacy. Una tarea creada antes de la 1.17.0 puede traer un nombre que
    se unio a otro.

.PARAMETER Port
    Puerto del backend local. Por defecto 3001.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('updates','cleanup','startup','ram','network','services','power','apps','privacy','gaming','integrity','contextmenu','oemdebloat','searchindex','smartdisk','shadercache','devspace')]
    [string]$Module,

    [int]$Port = 3001
)

$ErrorActionPreference = 'Stop'
$merged = @{ searchindex = 'privacy'; shadercache = 'cleanup'; oemdebloat = 'services' }
if ($merged[$Module]) { $Module = $merged[$Module] }
$base = "http://127.0.0.1:$Port"
. (Join-Path $PSScriptRoot 'Language.ps1')
. (Join-Path $PSScriptRoot 'Cli.ps1')

function Show-Popup([string]$text, [string]$title) {
    Add-Type -AssemblyName System.Windows.Forms | Out-Null
    [System.Windows.Forms.MessageBox]::Show($text, $title) | Out-Null
}

# El backend solo acepta peticiones con Origin propio (ver server.js).
$headers = @{ 'Origin' = $base; 'Content-Type' = 'application/json' }

function Format-Counts($obj, $prefix = '') {
    foreach ($p in $obj.PSObject.Properties) {
        if ($p.Name -in @('lastScan', 'reportPath', 'error')) { continue }
        if ($p.Value -is [System.Management.Automation.PSCustomObject]) {
            Format-Counts $p.Value "$($p.Name) "
        } elseif ($p.Value -isnot [System.Array] -and -not [string]::IsNullOrWhiteSpace($p.Value)) {
            # Sin esto el popup lista los campos que no aplican (bateria y
            # desgaste en un equipo de escritorio) como lineas vacias.
            "$prefix$($p.Name): $($p.Value)"
        }
    }
}

$open = $true
try { Invoke-WebRequest -Uri "$base/api/health" -TimeoutSec 5 -UseBasicParsing | Out-Null } catch { $open = $false }

if (-not $open) {
    # Sin la app abierta escanea la CLI. Tampoco cambia nada.
    $run = Invoke-Cli "scan $Module --json"
    if ($run.code -ne 0) {
        Show-Popup (T 'El escaneo de {module} falló: {message}' @{ module = $Module; message = $run.err }) "OptiHelx - $Module"
        exit 1
    }
    $counts = $run.out | ConvertFrom-Json
} else {
    # La app instalada pide su clave en la ruta (server.js) y la deja en los datos del usuario.
    $root = Split-Path $PSScriptRoot -Parent
    $data = if ((Split-Path $root -Leaf) -eq '_up_') { Join-Path $env:APPDATA 'optihelx' } else { $root }
    $keyFile = Join-Path $data 'session.key'
    if (Test-Path -LiteralPath $keyFile) { $base = "$base/$(Get-Content -LiteralPath $keyFile -Raw)" }

    try {
        # El escaneo es de solo lectura: nunca modifica el sistema.
        $job = (Invoke-RestMethod -Uri "$base/api/scan/$Module" -Method Post -Headers $headers -Body '{}' -TimeoutSec 30).job
        while ($job.status -in @('running', 'cancelling')) {
            Start-Sleep -Seconds 5
            $job = (Invoke-RestMethod -Uri "$base/api/jobs/$($job.id)" -TimeoutSec 30).job
        }
        if ($job.status -eq 'cancelled') { exit 0 }
        if ($job.status -ne 'done') { throw $job.error }
    } catch {
        Show-Popup (T 'El escaneo de {module} falló: {message}' @{ module = $Module; message = $_.Exception.Message }) "OptiHelx - $Module"
        exit 1
    }

    # El resumen sale del backend, que ya resuelve su propio directorio de datos.
    #
    # Antes se armaba la ruta del counts.json a mano desde $PSScriptRoot: en la app
    # instalada apuntaba dentro de resources (donde no hay reportes) y corriendo
    # desde el repo leia una copia que el escaneo recien lanzado no habia tocado,
    # porque el backend escribe en %APPDATA%.
    try {
        $status = Invoke-WebRequest -Uri "$base/api/status" -TimeoutSec 30 -UseBasicParsing |
            Select-Object -ExpandProperty Content | ConvertFrom-Json
    } catch {
        Show-Popup (T 'Escaneo de {module} completado, pero no se pudo leer el resumen.' @{ module = $Module }) "OptiHelx - $Module"
        exit 0
    }
    $counts = $status.$Module
}

$lines = Format-Counts $counts

Show-Popup (($lines -join "`n") + "`n`n" + (T 'Abre OptiHelx para ver el detalle y actuar.')) "OptiHelx - $Module"
