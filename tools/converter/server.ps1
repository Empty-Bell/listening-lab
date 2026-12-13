# Listening Lab 로컬 변환 서버: 웹앱이 유튜브 링크를 보내면 이 PC에서 convert.ps1 로 변환하고, 결과 파일을 웹앱에 돌려줍니다.
# http://127.0.0.1:8790 에서만 듣고(이 PC 밖에서는 접속 불가), 아래 두 주소의 웹페이지만 호출할 수 있어요.
param([switch]$InstallStartup, [switch]$RemoveStartup)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Here    = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root    = Join-Path $env:USERPROFILE 'ListeningLab'
$Inbox   = Join-Path $Root 'inbox'
$JobsDir = Join-Path $Root 'work\jobs'
$Port    = 8790
$Origins = @('https://empty-bell.github.io', 'http://localhost:5173')
$Version = 1
New-Item -ItemType Directory -Force -Path $Inbox, $JobsDir | Out-Null

# ---------- 로그인할 때 자동 실행 (창 없이) ----------
$Startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Listening Lab 서버.lnk'
if ($InstallStartup -or $RemoveStartup) {
  if ($RemoveStartup) { Remove-Item $Startup -ErrorAction SilentlyContinue; Write-Host '자동 실행을 껐어요.'; exit }
  $w = New-Object -ComObject WScript.Shell
  $l = $w.CreateShortcut($Startup)
  $l.TargetPath = 'powershell.exe'
  $l.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Here\server.ps1`""
  $l.WorkingDirectory = $Here; $l.WindowStyle = 7; $l.Save()
  Write-Host '로그인할 때 서버가 자동으로 켜지게 했어요.'
  Start-Process powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Here\server.ps1`"" -WindowStyle Hidden
  exit
}

$Jobs = @{}   # id -> @{ proc; log; url; started }

function Job-Status($id) {
  $j = $Jobs[$id]; if (-not $j) { return $null }
  $st = @{ id = $id; url = $j.url; state = 'running'; stage = 'start'; pct = 0; msg = '준비 중'; elapsed = [int]((Get-Date) - $j.started).TotalSeconds }
  $lines = @(); if (Test-Path $j.log) { $lines = Get-Content -LiteralPath $j.log -Encoding UTF8 -ErrorAction SilentlyContinue }
  foreach ($l in $lines) {
    if ($l -like '@@P|*') {
      $f = $l.Split('|'); $st.stage = $f[1]; $st.pct = [int]$f[2]; $st.msg = $f[3]
      if ($f.Count -gt 4) { $st.dur = [double]$f[4]; $st.stageAt = $j.stageAt[$f[1]] }
      if (-not $j.stageAt.ContainsKey($f[1])) { $j.stageAt[$f[1]] = [int]((Get-Date) - $j.started).TotalSeconds }
      $st.stageSince = $st.elapsed - $j.stageAt[$f[1]]
    } elseif ($l -like '@@DONE|*') { $f = $l.Split('|'); $st.state = 'done'; $st.audio = $f[1]; $st.srt = $f[2]; $st.pct = 100; $st.msg = '완료' }
    elseif ($l -like '@@ERR|*') { $st.state = 'error'; $st.msg = $l.Substring(6) }
  }
  if ($st.state -eq 'running' -and $j.proc.HasExited) { $st.state = 'error'; if ($st.msg -eq '준비 중' -or -not $st.msg) { $st.msg = '변환기가 중간에 멈췄어요.' } }
  if ($st.state -eq 'running' -and $st.stage -ne 'transcribe') {
    $tail = @($lines | Where-Object { $_ -and $_ -notlike '@@*' } | Select-Object -Last 1)
    if ($tail -and $st.stage -eq 'start') { $st.msg = ([string]$tail[0]).Trim() }
  }
  return $st
}

function Start-Job2($url) {
  $id = (Get-Date -Format 'yyyyMMddHHmmss') + (Get-Random -Maximum 999)
  $log = Join-Path $JobsDir "$id.log"
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $safe = $url -replace '"', ''
  $psi.Arguments = "/c powershell -NoProfile -ExecutionPolicy Bypass -File `"$Here\convert.ps1`" -NoPause -Machine `"$safe`" > `"$log`" 2>&1"
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $p = [Diagnostics.Process]::Start($psi)
  $Jobs[$id] = @{ proc = $p; log = $log; url = $url; started = Get-Date; stageAt = @{} }
  return $id
}

# ---------- 아주 작은 HTTP 서버 ----------
function To-Json($o) { if ($null -eq $o) { return 'null' } return ($o | ConvertTo-Json -Depth 4 -Compress) }
function Send($stream, $code, $body, $ctype, $origin) {
  $reason = @{ 200 = 'OK'; 204 = 'No Content'; 400 = 'Bad Request'; 403 = 'Forbidden'; 404 = 'Not Found'; 500 = 'Error' }[$code]
  if ($body -is [string]) { $bytes = [Text.Encoding]::UTF8.GetBytes($body) } elseif ($null -eq $body) { $bytes = [byte[]]@() } else { $bytes = $body }
  $h = "HTTP/1.1 $code $reason`r`nContent-Type: $ctype`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`nCache-Control: no-store`r`n"
  if ($origin) { $h += "Access-Control-Allow-Origin: $origin`r`nVary: Origin`r`nAccess-Control-Allow-Methods: GET, POST, OPTIONS`r`nAccess-Control-Allow-Headers: Content-Type`r`nAccess-Control-Allow-Private-Network: true`r`n" }
  $hb = [Text.Encoding]::ASCII.GetBytes($h + "`r`n")
  $stream.Write($hb, 0, $hb.Length)
  if ($bytes.Length) { $stream.Write($bytes, 0, $bytes.Length) }
}
function Read-Request($client) {
  $s = $client.GetStream(); $s.ReadTimeout = 5000
  $buf = New-Object byte[] 65536; $ms = New-Object IO.MemoryStream
  $headEnd = -1
  while ($headEnd -lt 0) {
    $n = $s.Read($buf, 0, $buf.Length); if ($n -le 0) { return $null }
    $ms.Write($buf, 0, $n)
    $all = [Text.Encoding]::ASCII.GetString($ms.ToArray()); $headEnd = $all.IndexOf("`r`n`r`n")
    if ($ms.Length -gt 1MB) { return $null }
  }
  $raw = $ms.ToArray(); $head = [Text.Encoding]::ASCII.GetString($raw, 0, $headEnd)
  $lines = $head -split "`r`n"; $first = $lines[0] -split ' '
  $hdr = @{}; foreach ($l in $lines[1..($lines.Count - 1)]) { $k = $l.IndexOf(':'); if ($k -gt 0) { $hdr[$l.Substring(0, $k).Trim().ToLower()] = $l.Substring($k + 1).Trim() } }
  $len = 0; if ($hdr['content-length']) { $len = [int]$hdr['content-length'] }
  $have = $raw.Length - $headEnd - 4
  while ($have -lt $len) { $n = $s.Read($buf, 0, $buf.Length); if ($n -le 0) { break }; $ms.Write($buf, 0, $n); $have += $n }
  $raw = $ms.ToArray()
  $body = ''; if ($len -gt 0) { $body = [Text.Encoding]::UTF8.GetString($raw, $headEnd + 4, [Math]::Min($len, $raw.Length - $headEnd - 4)) }
  return @{ method = $first[0]; path = $first[1]; headers = $hdr; body = $body; stream = $s }
}

$listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, $Port)
try { $listener.Start() } catch { Write-Host "포트 $Port 를 쓸 수 없어요. 서버가 이미 켜져 있을 수 있어요."; exit 1 }
Write-Host "Listening Lab 서버가 켜졌어요: http://127.0.0.1:$Port  (이 창을 닫으면 꺼져요)"

while ($true) {
  $client = $listener.AcceptTcpClient()
  try {
    $r = Read-Request $client
    if (-not $r) { continue }
    $origin = $r.headers['origin']
    $ok = $Origins -contains $origin
    $path, $query = $r.path -split '\?', 2
    $q = @{}; if ($query) { foreach ($kv in $query -split '&') { $a, $b = $kv -split '=', 2; $q[$a] = [Uri]::UnescapeDataString(($b -replace '\+', ' ')) } }
    if ($origin -and -not $ok) { Send $r.stream 403 '{"error":"origin"}' 'application/json' $null; continue }
    $o = if ($ok) { $origin } else { $null }
    if ($r.method -eq 'OPTIONS') { Send $r.stream 204 $null 'text/plain' $o; continue }
    Write-Host "$(Get-Date -Format 'HH:mm:ss') $($r.method) $path"
    switch -Regex ($path) {
      '^/ping$' { Send $r.stream 200 (To-Json @{ ok = $true; v = $Version }) 'application/json; charset=utf-8' $o; break }
      '^/jobs$' {
        if ($r.method -ne 'POST') { Send $r.stream 400 '{"error":"method"}' 'application/json' $o; break }
        $url = ''; try { $url = ($r.body | ConvertFrom-Json).url } catch { }
        if ($url -notmatch '^https://(www\.|m\.|music\.)?(youtube\.com|youtu\.be)/') { Send $r.stream 400 (To-Json @{ error = '유튜브 링크만 받을 수 있어요.' }) 'application/json; charset=utf-8' $o; break }
        $id = Start-Job2 $url
        Send $r.stream 200 (To-Json @{ id = $id }) 'application/json' $o; break
      }
      '^/jobs/(\w+)$' { $st = Job-Status $Matches[1]; if ($st) { Send $r.stream 200 (To-Json $st) 'application/json; charset=utf-8' $o } else { Send $r.stream 404 '{"error":"job"}' 'application/json' $o }; break }
      '^/file$' {
        $name = $q['name']
        if (-not $name -or $name -match '[\\/]|\.\.') { Send $r.stream 400 '{"error":"name"}' 'application/json' $o; break }
        $f = Join-Path $Inbox $name
        if (-not (Test-Path -LiteralPath $f)) { Send $r.stream 404 '{"error":"file"}' 'application/json' $o; break }
        $ct = if ($name -like '*.srt') { 'text/plain; charset=utf-8' } else { 'audio/webm' }
        Send $r.stream 200 ([IO.File]::ReadAllBytes($f)) $ct $o; break
      }
      default { Send $r.stream 404 '{"error":"path"}' 'application/json' $o }
    }
  } catch { Write-Host "오류: $($_.Exception.Message)" }
  finally { try { $client.Close() } catch { } }
}
