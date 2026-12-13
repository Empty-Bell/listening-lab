# Listening Lab 변환기 (M1)
# 오디오 · 회의 녹화 영상 · 유튜브 링크  ->  <이름>.webm (Opus 48kbps 모노) + <이름>.srt (Vibe, 화자 구분)
# 결과는 %USERPROFILE%\ListeningLab\inbox 에 생깁니다. 모두 무료 도구(Vibe, ffmpeg, yt-dlp, Deno)만 씁니다.
param([switch]$NoPause, [switch]$Machine, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Inputs)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ProgressPreference = 'SilentlyContinue'

$Here      = Split-Path -Parent $MyInvocation.MyCommand.Path
$Home2     = $env:USERPROFILE
$Root      = Join-Path $Home2 'ListeningLab'
$Inbox     = Join-Path $Root 'inbox'
$ToolsDir  = Join-Path $Root 'tools'
$WorkDir   = Join-Path $Root 'work'
$VibeData  = Join-Path $env:LOCALAPPDATA 'github.com.thewh1teagle.vibe'
$ConfigPath = Join-Path $Root 'config.json'
$Port      = 8771
$Utf8      = New-Object Text.UTF8Encoding $false

New-Item -ItemType Directory -Force -Path $Inbox, $ToolsDir, $WorkDir | Out-Null

function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }
function Fail($msg) { Say "`n[중단] $msg" 'Red'; throw $msg }
# -Machine: progress lines for the local server (server.ps1) -> @@P|stage|percent|message
function P($stage, $pct, $msg) { if ($Machine) { Write-Host "@@P|$stage|$pct|$msg" } }
function Media-Duration($path) {
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  $txt = (& $script:FfmpegPath -hide_banner -i $path 2>&1 | ForEach-Object { "$_" }) -join "`n"
  $ErrorActionPreference = $old
  if ($txt -match 'Duration:\s*(\d+):(\d+):([\d.]+)') { return [int]$Matches[1] * 3600 + [int]$Matches[2] * 60 + [double]$Matches[3] }
  return 0
}

# ---------- 설정 (config.json 으로 덮어쓰기 가능) ----------
$Config = @{ vibe = ''; ffmpeg = ''; model = ''; vad = ''; diarize = ''; language = 'en'; bitrate = '48k' }
if (Test-Path $ConfigPath) {
  $c = Get-Content $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($k in @($Config.Keys)) { if ($c.$k) { $Config[$k] = $c.$k } }
}

function First-Existing([string[]]$paths) { foreach ($p in $paths) { if ($p -and (Test-Path $p)) { return (Resolve-Path $p).Path } } return $null }
function On-Path($name) { $c = Get-Command $name -ErrorAction SilentlyContinue; if ($c) { return $c.Source } return $null }

# ---------- 도구 찾기 ----------
function Find-Vibe {
  $p = First-Existing @($Config.vibe, (On-Path 'vibe'),
    (Join-Path $env:LOCALAPPDATA 'vibe\vibe.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\vibe\vibe.exe'),
    (Join-Path $env:ProgramFiles 'vibe\vibe.exe'), (Join-Path ${env:ProgramFiles(x86)} 'vibe\vibe.exe'))
  if (-not $p) { Fail 'Vibe(vibe.exe)를 찾지 못했어요. Vibe를 설치했거나, config.json 의 "vibe" 에 경로를 적어 주세요.' }
  return $p
}
# Vibe 창이 열려 있으면 vibe.exe 명령은 열린 창으로 넘어가 버려서, 함께 설치된 vibe-server.exe 를 직접 씁니다.
function Find-VibeServer($vibeExe) {
  $p = First-Existing @((Join-Path (Split-Path $vibeExe) 'vibe-server.exe'))
  if (-not $p) { Say '  vibe-server.exe 가 없어 vibe.exe 로 실행해요. Vibe 창이 열려 있으면 닫아 주세요.' 'Yellow'; return $vibeExe }
  return $p
}
function Find-Ffmpeg($vibeExe) {
  $p = First-Existing @($Config.ffmpeg, (On-Path 'ffmpeg'), (Join-Path (Split-Path $vibeExe) 'ffmpeg.exe'), (Join-Path $ToolsDir 'ffmpeg.exe'))
  if (-not $p) { Fail 'ffmpeg 를 찾지 못했어요. config.json 의 "ffmpeg" 에 경로를 적어 주세요.' }
  return $p
}
function Get-Download($url, $dest) {
  Say "  내려받는 중: $url"
  Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing
}
function Find-YtDlp {
  $p = First-Existing @((Join-Path $ToolsDir 'yt-dlp.exe'), (On-Path 'yt-dlp'), (Join-Path $VibeData 'yt-dlp.exe'))
  if (-not $p) {
    $p = Join-Path $ToolsDir 'yt-dlp.exe'
    Get-Download 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' $p
  } elseif ($p -eq (Join-Path $ToolsDir 'yt-dlp.exe')) {
    try { & $p -U 2>&1 | Out-Null } catch { }   # 유튜브가 바뀌면 최신판이 필요해요
  }
  return $p
}
function Find-Deno {
  $p = First-Existing @((On-Path 'deno'), (Join-Path $ToolsDir 'deno.exe'))
  if (-not $p) {
    $zip = Join-Path $WorkDir 'deno.zip'
    Get-Download 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip' $zip
    Expand-Archive -Path $zip -DestinationPath $ToolsDir -Force
    Remove-Item $zip -Force
    $p = Join-Path $ToolsDir 'deno.exe'
  }
  return $p
}
function Find-Models {
  $dirs = @($VibeData, (Join-Path $VibeData 'models'))
  $store = Join-Path $VibeData 'app_config.json'
  if (Test-Path $store) { try { $s = Get-Content $store -Raw -Encoding UTF8 | ConvertFrom-Json; if ($s.models_folder) { $dirs = @($s.models_folder) + $dirs } } catch { } }
  $files = foreach ($d in $dirs) { if (Test-Path $d) { Get-ChildItem -Path $d -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -in '.bin', '.gguf' } } }
  $files = @($files | Sort-Object FullName -Unique)
  $isDiar = { param($f) $f.Name -match 'diar|sortformer' }
  $isVad  = { param($f) $f.Name -match 'silero|vad' }
  $asr = $files | Where-Object { -not (& $isDiar $_) -and -not (& $isVad $_) }
  $model = $Config.model
  if (-not $model) {
    $pick = ($asr | Where-Object Name -match 'parakeet' | Select-Object -First 1)
    if (-not $pick) { $pick = ($asr | Where-Object Name -match 'nemotron' | Select-Object -First 1) }
    if (-not $pick) { $pick = ($asr | Sort-Object Length -Descending | Select-Object -First 1) }
    if ($pick) { $model = $pick.FullName }
  }
  $vad = $Config.vad; if (-not $vad) { $v = $files | Where-Object { & $isVad $_ } | Select-Object -First 1; if ($v) { $vad = $v.FullName } }
  $diar = $Config.diarize; if (-not $diar) { $d = $files | Where-Object { & $isDiar $_ } | Sort-Object { $_.Name -notmatch 'nemotron' } | Select-Object -First 1; if ($d) { $diar = $d.FullName } }
  if (-not $model) { Fail "Vibe 모델을 찾지 못했어요($VibeData). Vibe에서 모델을 한 번 내려받거나 config.json 의 ""model"" 에 경로를 적어 주세요." }
  return @{ model = $model; vad = $vad; diarize = $diar }
}

# ---------- 시간·자막 ----------
function SrtTime([double]$s) {
  if ($s -lt 0) { $s = 0 }
  $ms = [int64][Math]::Round($s * 1000)
  $h = [Math]::Floor($ms / 3600000); $m = [Math]::Floor(($ms % 3600000) / 60000); $sec = [Math]::Floor(($ms % 60000) / 1000); $r = $ms % 1000
  return ('{0:00}:{1:00}:{2:00},{3:000}' -f $h, $m, $sec, $r)
}
function Json-ToSrt($json) {
  $sb = New-Object Text.StringBuilder
  $i = 0
  foreach ($seg in $json.segments) {
    $text = ([string]$seg.text).Trim() -replace '-->', '->'
    if (-not $text) { continue }
    $i++
    if ($i -gt 1) { [void]$sb.Append("`n") }
    $prefix = ''
    if ($null -ne $seg.speaker) { $prefix = "[Speaker $([int]$seg.speaker + 1)] " }
    [void]$sb.Append("$i`n$(SrtTime $seg.start) --> $(SrtTime $seg.end)`n$prefix$text`n")
  }
  return $sb.ToString()
}

function Safe-Name($name) {
  $n = ($name -replace '[\\/:*?"<>|]', ' ' -replace '\s+', ' ').Trim()
  if ($n.Length -gt 80) { $n = $n.Substring(0, 80).Trim() }
  if (-not $n) { $n = 'lesson-' + (Get-Date -Format 'yyyyMMdd-HHmmss') }
  return $n
}

# ---------- Vibe 서버 ----------
$Server = $null
function Start-Vibe($vibeExe, $model) {
  Say "  Vibe 모델 불러오는 중: $(Split-Path $model -Leaf)"
  $env:VIBE_SERVER_ALLOW_LOCAL_PATH = '1'
  $env:VIBE_SERVER_FFMPEG_PATH = $script:FfmpegPath
  Remove-Item Env:GGML_BACKEND_PATH -ErrorAction SilentlyContinue
  $script:Server = Start-Process -FilePath $vibeExe -ArgumentList @('serve', "`"$model`"", '--port', "$Port") -WindowStyle Hidden -PassThru
  for ($t = 0; $t -lt 180; $t++) {
    Start-Sleep -Seconds 1
    if ($script:Server.HasExited) { Fail "Vibe 서버가 바로 종료됐어요(코드 $($script:Server.ExitCode)). Vibe를 최신 버전으로 올려 주세요." }
    try { $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/ready" -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { return } } catch { }
  }
  Fail 'Vibe 서버가 3분 안에 준비되지 않았어요.'
}
function Stop-Vibe { if ($script:Server -and -not $script:Server.HasExited) { try { Stop-Process -Id $script:Server.Id -Force } catch { } } }

function Transcribe($audioPath, $models, $outSrt) {
  $resultPath = Join-Path $WorkDir 'result.json'
  if (Test-Path $resultPath) { Remove-Item $resultPath -Force }
  $curlArgs = @('-sS', '--fail-with-body', '--max-time', '0', '-o', $resultPath,
    '-F', "path=$audioPath", '-F', 'response_format=verbose_json', '-F', "language=$($Config.language)")
  if ($models.vad)     { $curlArgs += @('-F', "vad_model=$($models.vad)") }
  if ($models.diarize) { $curlArgs += @('-F', "diarize_model=$($models.diarize)") }
  $curlArgs += "http://127.0.0.1:$Port/v1/audio/transcriptions"
  $t0 = Get-Date
  & curl.exe @curlArgs
  if ($LASTEXITCODE -ne 0) { $body = ''; if (Test-Path $resultPath) { $body = Get-Content $resultPath -Raw -Encoding UTF8 }; Fail "Vibe 전사 실패: $body" }
  $json = Get-Content $resultPath -Raw -Encoding UTF8 | ConvertFrom-Json
  [IO.File]::WriteAllText($outSrt, (Json-ToSrt $json), $Utf8)
  $n = @($json.segments).Count
  $spk = @($json.segments | Where-Object { $null -ne $_.speaker } | ForEach-Object { $_.speaker } | Sort-Object -Unique).Count
  Say ("  자막 완료: {0}줄, 화자 {1}명, {2:N0}초" -f $n, $spk, ((Get-Date) - $t0).TotalSeconds) 'Green'
}

# ---------- 한 건 처리 ----------
function Process-One($item, $ctx) {
  $item = $item.Trim().Trim('"')
  if (-not $item) { return }
  Say "`n▶ $item" 'Cyan'
  $source = $item
  $baseName = $null
  $existingSrt = $null

  if ($item -match '^https?://') {
    if (-not $ctx.ytdlp) { $ctx.ytdlp = Find-YtDlp; $ctx.deno = Find-Deno }
    Say '  유튜브 오디오 받는 중'
    P 'download' 0 '유튜브 오디오 받는 중'
    # ASCII-only work name: titles can hold characters (e.g. ｜) that the console code page garbles
    $tag = 'yt-' + (Get-Date -Format 'yyyyMMddHHmmssfff')
    $tmpl = Join-Path $WorkDir "$tag.%(ext)s"
    $titleFile = Join-Path $WorkDir "$tag.title.txt"
    $env:PYTHONIOENCODING = 'utf-8'
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $ytErr = New-Object Collections.Generic.List[string]
    & $ctx.ytdlp --no-playlist --ignore-config -f 'bestaudio/best' --js-runtimes "deno:$($ctx.deno)" `
      --ffmpeg-location $ctx.ffmpeg -o $tmpl --print-to-file '%(id)s %(title)s' $titleFile --quiet --no-warnings `
      --progress --newline --progress-template 'download:@@YT %(progress._percent_str)s' -- $item 2>&1 | ForEach-Object {
        $l = "$_"
        if ($l -match '@@YT\s*([\d.]+)%') { P 'download' ([int][double]$Matches[1]) '유튜브 오디오 받는 중' }
        elseif ($l -match 'ERROR|WARNING') { $ytErr.Add($l.Trim()); Say "  $l" 'Yellow' }
      }
    $code = $LASTEXITCODE; $ErrorActionPreference = $old
    $got = Get-ChildItem -LiteralPath $WorkDir -File | Where-Object { $_.Name -like "$tag.*" -and $_.Name -notlike '*.title.txt' -and $_.Extension -notin '.part', '.ytdl' } | Select-Object -First 1
    if ($code -ne 0 -or -not $got) {
      $why = ($ytErr | Where-Object { $_ -match 'ERROR' } | Select-Object -Last 1)
      if (-not $why) { $why = ($ytErr | Select-Object -Last 1) }
      Fail ("유튜브 오디오를 받지 못했어요" + $(if ($why) { " — $($why -replace '^ERROR:\s*', '')" } else { " (yt-dlp 종료 코드 $code)" }))
    }
    $source = $got.FullName
    $title = ''; if (Test-Path -LiteralPath $titleFile) { $title = (Get-Content -LiteralPath $titleFile -Raw -Encoding UTF8).Trim(); Remove-Item -LiteralPath $titleFile -Force }
    $vidId, $vidTitle = ($title + ' ') -split ' ', 2
    if (-not $vidTitle.Trim()) { $vidTitle = $tag }
    $baseName = (Safe-Name ($vidTitle -replace '[\uFF5C]', '-')) + $(if ($vidId) { " [$vidId]" } else { '' })
  } else {
    if (-not (Test-Path -LiteralPath $source)) { Fail "파일이 없어요: $source" }
    $source = (Resolve-Path -LiteralPath $source).Path
    $baseName = Safe-Name ([IO.Path]::GetFileNameWithoutExtension($source))
    $side = [IO.Path]::ChangeExtension($source, '.srt')
    if (Test-Path -LiteralPath $side) { $existingSrt = $side }
  }

  $outAudio = Join-Path $Inbox "$baseName.webm"
  $outSrt   = Join-Path $Inbox "$baseName.srt"

  Say '  오디오 압축 중 (Opus, 모노)'
  P 'compress' 0 '오디오 압축 중'
  & $ctx.ffmpeg -hide_banner -loglevel error -y -i $source -vn -ac 1 -ar 48000 -c:a libopus -b:a $Config.bitrate -application voip $outAudio
  if ($LASTEXITCODE -ne 0) { Fail 'ffmpeg 압축에 실패했어요.' }
  Say ("  오디오 완료: {0:N1}MB" -f ((Get-Item -LiteralPath $outAudio).Length / 1MB)) 'Green'

  if ($existingSrt) {
    Copy-Item -LiteralPath $existingSrt -Destination $outSrt -Force
    Say '  같은 이름의 srt가 있어서 그대로 썼어요' 'Green'
  } else {
    if (-not $ctx.serverUp) { Start-Vibe $ctx.server $ctx.models.model; $ctx.serverUp = $true }
    P 'transcribe' 0 "자막 만드는 중|$(Media-Duration $outAudio)"
    Say '  자막 만드는 중 (66분 회의는 한참 걸릴 수 있어요)'
    Transcribe $source $ctx.models $outSrt
  }
  if ($item -match '^https?://') { Remove-Item -LiteralPath $source -Force -ErrorAction SilentlyContinue }
  Say "  → $outAudio`n  → $outSrt" 'Green'
  if ($Machine) { Write-Host "@@DONE|$(Split-Path $outAudio -Leaf)|$(Split-Path $outSrt -Leaf)" }
}

# ---------- 시작 ----------
try {
  Say 'Listening Lab 변환기' 'White'
  if (-not $Inputs -or $Inputs.Count -eq 0) {
    $line = Read-Host '유튜브 링크나 파일 경로를 붙여넣으세요 (여러 개는 줄마다 하나씩, 빈 줄로 끝)'
    $Inputs = @()
    while ($line) { $Inputs += $line; $line = Read-Host ' ' }
  }
  $vibe = Find-Vibe
  $ctx = @{ vibe = $vibe; server = (Find-VibeServer $vibe); ffmpeg = (Find-Ffmpeg $vibe); models = (Find-Models); serverUp = $false; ytdlp = $null; deno = $null }
  $script:FfmpegPath = $ctx.ffmpeg
  Say "  Vibe: $($ctx.server)"
  Say "  모델: $(Split-Path $ctx.models.model -Leaf) · VAD: $(if ($ctx.models.vad) { Split-Path $ctx.models.vad -Leaf } else { '없음' }) · 화자 구분: $(if ($ctx.models.diarize) { Split-Path $ctx.models.diarize -Leaf } else { '없음(모델을 Vibe에서 받아 주세요)' })"
  if ($ctx.models.model -match '\.gguf$' -and -not $ctx.models.vad) { Fail 'Parakeet·Nemotron 모델은 VAD 모델이 필요해요. Vibe에서 VAD 모델을 내려받아 주세요.' }
  $ok = 0
  foreach ($i in $Inputs) { try { Process-One $i $ctx; $ok++ } catch { Say "  이 항목은 건너뛰었어요: $($_.Exception.Message)" 'Yellow'; if ($Machine) { Write-Host "@@ERR|$($_.Exception.Message)" } } }
  Say "`n완료: $ok / $($Inputs.Count)건. 결과 폴더를 열게요." 'White'
  if (-not $NoPause -and -not $Machine) { Start-Process explorer.exe $Inbox }
} catch {
  Say "오류: $($_.Exception.Message)" 'Red'
  if ($Machine) { Write-Host "@@ERR|$($_.Exception.Message)" }
} finally {
  Stop-Vibe
  if (-not $NoPause -and -not $Machine) { Read-Host "`n엔터를 누르면 창이 닫혀요" }
}
