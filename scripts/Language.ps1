<#
.SYNOPSIS
    T: traduce los avisos de las tareas programadas al idioma de la app.

.DESCRIPTION
    Mismos textos que la interfaz (locales\<idioma>.json) y mismo idioma, el que la app
    guarda en language.json. Si algo de eso no se puede leer, el aviso sale en espanol.
#>
$script:Messages = $null
try {
    $root = Split-Path $PSScriptRoot -Parent
    $data = if ((Split-Path $root -Leaf) -eq '_up_') { Join-Path $env:APPDATA 'optihelx' } else { $root }
    $lang = (Get-Content -LiteralPath (Join-Path $data 'language.json') -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).language
    # No ConvertFrom-Json: en PowerShell 5.1 falla con claves que solo difieren en mayusculas.
    Add-Type -AssemblyName System.Web.Extensions
    $file = Join-Path $root "locales\$lang.json"
    $script:Messages = (New-Object System.Web.Script.Serialization.JavaScriptSerializer).DeserializeObject((Get-Content -LiteralPath $file -Raw -Encoding UTF8 -ErrorAction Stop))
} catch { $script:Messages = $null }

function T([string]$text, [hashtable]$values = @{}) {
    if ($script:Messages -and $script:Messages[$text]) { $text = $script:Messages[$text] }
    foreach ($key in $values.Keys) { $text = $text.Replace("{$key}", [string]$values[$key]) }
    $text
}
