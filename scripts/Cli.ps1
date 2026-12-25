<#
.SYNOPSIS
    Invoke-Cli: corre la CLI de OptiHelx (server\cli.js) con el Node incluido, sin que la app este abierta.
#>
function Invoke-Cli([string]$arguments) {
    $root = Split-Path $PSScriptRoot -Parent
    # La app instalada (Tauri deja sus archivos en _up_) guarda sus datos en AppData: los reportes, el
    # historial y el diario para deshacer tienen que quedar donde ella los lee.
    if ((Split-Path $root -Leaf) -eq '_up_') { $env:OPTIHELX_DATA_DIR = Join-Path $env:APPDATA 'optihelx' }

    $node = @((Join-Path $root 'resources\node\node.exe'), (Get-Command node -ErrorAction SilentlyContinue).Source, (Join-Path $env:ProgramFiles 'nodejs\node.exe')) |
        Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
    if (-not $node) { return @{ code = 1; out = ''; err = (T 'Error: no se encontró node.exe') } }
    $cli = Join-Path $root 'server\cli.js'
    if (-not (Test-Path -LiteralPath $cli)) { return @{ code = 1; out = ''; err = (T 'Error: no se encontró {path}' @{ path = $cli }) } }

    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $node
    $info.Arguments = "`"$cli`" $arguments"
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $info.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $proc = [System.Diagnostics.Process]::Start($info)
    # Las dos salidas a la vez: leidas en orden, la CLI se bloquea al llenar la de errores,
    # por donde manda el avance.
    $errTask = $proc.StandardError.ReadToEndAsync()
    $out = $proc.StandardOutput.ReadToEnd()
    $proc.WaitForExit()
    @{ code = $proc.ExitCode; out = $out; err = $errTask.Result.Trim() }
}
