$ErrorActionPreference = 'Stop'

$service = Join-Path $PSScriptRoot '.venv-libretranslate\Scripts\libretranslate.exe'
if (-not (Test-Path -LiteralPath $service)) {
    throw 'LibreTranslate belum terpasang. Buat venv .venv-libretranslate lalu jalankan pip install libretranslate.'
}

$dataRoot = Join-Path $PSScriptRoot '.argos-data'
$env:XDG_DATA_HOME = Join-Path $dataRoot 'share'
$env:XDG_CONFIG_HOME = Join-Path $dataRoot 'config'
$env:XDG_CACHE_HOME = Join-Path $dataRoot 'cache'
$env:PYTHONIOENCODING = 'utf-8'
$env:PYTHONUTF8 = '1'

New-Item -ItemType Directory -Path @(
    $env:XDG_DATA_HOME,
    $env:XDG_CONFIG_HOME,
    $env:XDG_CACHE_HOME
) -Force | Out-Null

& $service --host 127.0.0.1 --port 5000 --load-only id,en --disable-web-ui --disable-files-translation
exit $LASTEXITCODE
