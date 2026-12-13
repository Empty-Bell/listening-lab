# Listening Lab converter update: download the latest converter files into ListeningLab\converter and restart the local server.
# Run (Win+R):  powershell -ep bypass -c "iwr https://raw.githubusercontent.com/Empty-Bell/listening-lab/main/tools/converter/update.ps1 -UseB|iex"
# This file is ASCII-only on purpose: 'iwr | iex' may decode non-ASCII text wrongly on Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$dir = Join-Path $env:USERPROFILE 'ListeningLab\converter'
$base = 'https://raw.githubusercontent.com/Empty-Bell/listening-lab/main/tools/converter/'
try {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $bak = Join-Path $env:USERPROFILE ('ListeningLab\converter_backup_' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  if (Test-Path (Join-Path $dir 'convert.ps1')) { Copy-Item $dir $bak -Recurse; Write-Host "Backup: $bak" }
  $files = @(
    @('convert.ps1', 'convert.ps1'),
    @('server.ps1', 'server.ps1'),
    @('%EB%A6%AC%EC%8A%A4%EB%8B%9D%EB%9E%A9_%EB%B3%80%ED%99%98.bat', (-join (47532,49828,45789,47017,95,48320,54872,46,98,97,116 | ForEach-Object { [char]$_ }))),
    @('%EB%A6%AC%EC%8A%A4%EB%8B%9D%EB%9E%A9_%EC%84%9C%EB%B2%84.bat', (-join (47532,49828,45789,47017,95,49436,48260,46,98,97,116 | ForEach-Object { [char]$_ }))),
    @('%EB%A6%AC%EC%8A%A4%EB%8B%9D%EB%9E%A9_%EC%84%9C%EB%B2%84_%EC%9E%90%EB%8F%99%EC%8B%A4%ED%96%89.bat', (-join (47532,49828,45789,47017,95,49436,48260,95,51088,46041,49892,54665,46,98,97,116 | ForEach-Object { [char]$_ })))
  )
  foreach ($f in $files) {
    Invoke-WebRequest -Uri ($base + $f[0] + '?t=' + [DateTime]::Now.Ticks) -OutFile (Join-Path $dir $f[1]) -UseBasicParsing
    Write-Host "Updated: $($f[0])"
  }
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*converter\server.ps1*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Sleep -Milliseconds 800
  Start-Process powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dir\server.ps1`"" -WindowStyle Hidden
  $ok = $false
  for ($i = 0; $i -lt 20 -and -not $ok; $i++) { Start-Sleep -Milliseconds 500; try { $r = Invoke-WebRequest 'http://127.0.0.1:8790/ping' -UseBasicParsing -TimeoutSec 2; $ok = $r.Headers['Content-Type'] -like '*charset*' } catch { } }
  if ($ok) { Write-Host "`nDONE - the new Listening Lab server is running." -ForegroundColor Green }
  else { Write-Host "`nFiles updated, but the server did not answer. Run the server .bat in ListeningLab\converter." -ForegroundColor Yellow }
} catch { Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red }
Start-Sleep -Seconds 4
