# Listening Lab 변환기 업데이트: 최신 변환기 파일을 받아 ListeningLab\converter 에 넣고, 로컬 서버를 새 버전으로 다시 켭니다.
# 실행: Win+R 에 붙여넣기  ->  powershell -ep bypass -c "iwr https://raw.githubusercontent.com/Empty-Bell/listening-lab/main/tools/converter/update.ps1 -UseB|iex"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ProgressPreference = 'SilentlyContinue'
$dir = Join-Path $env:USERPROFILE 'ListeningLab\converter'
$base = 'https://raw.githubusercontent.com/Empty-Bell/listening-lab/main/tools/converter/'
try {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $bak = Join-Path $env:USERPROFILE ('ListeningLab\converter_backup_' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  if (Test-Path (Join-Path $dir 'convert.ps1')) { Copy-Item $dir $bak -Recurse; Write-Host "기존 파일 백업: $bak" }
  foreach ($f in @(
  @('convert.ps1', 'convert.ps1'),
  @('server.ps1', 'server.ps1'),
  @('%EB%A6%AC%EC%8A%A4%EB%8B%9D%EB%9E%A9_%EB%B3%80%ED%99%98.bat', '리스닝랩_변환.bat'),
  @('%EB%A6%AC%EC%8A%A4%EB%8B%9D%EB%9E%A9_%EC%84%9C%EB%B2%84.bat', '리스닝랩_서버.bat'),
  @('%EB%A6%AC%EC%8A%A4%EB%8B%9D%EB%9E%A9_%EC%84%9C%EB%B2%84_%EC%9E%90%EB%8F%99%EC%8B%A4%ED%96%89.bat', '리스닝랩_서버_자동실행.bat')
  )) {
    Invoke-WebRequest -Uri ($base + $f[0] + '?t=' + [DateTime]::Now.Ticks) -OutFile (Join-Path $dir $f[1]) -UseBasicParsing
    Write-Host "받음: $($f[1])"
  }
  # 예전 서버 끄고 새 서버 켜기 (창 없이)
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*converter\server.ps1*' -and $_.ProcessId -ne $PID } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Start-Sleep -Milliseconds 800
  Start-Process powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dir\server.ps1`"" -WindowStyle Hidden
  $ok = $false
  for ($i = 0; $i -lt 20 -and -not $ok; $i++) { Start-Sleep -Milliseconds 500; try { $r = Invoke-WebRequest 'http://127.0.0.1:8790/ping' -UseBasicParsing -TimeoutSec 2; $ok = $r.Headers['Content-Type'] -like '*charset*' } catch { } }
  if ($ok) { Write-Host "`n완료! 새 서버가 켜졌어요. 웹앱에서 유튜브 링크를 다시 가져와 보세요." -ForegroundColor Green }
  else { Write-Host "`n파일은 바꿨지만 서버 확인이 안 됐어요. 리스닝랩_서버.bat 을 직접 실행해 주세요." -ForegroundColor Yellow }
} catch { Write-Host "오류: $($_.Exception.Message)" -ForegroundColor Red }
Start-Sleep -Seconds 4
