# 묵광 키오스크 실행(Windows 10/11). 따로 설치할 것이 없다: 기본 PowerShell과 Chrome(또는 Edge)만 쓴다.
# 브라우저가 닫히면 다시 연다. 멈출 때는 stop.bat
param([int]$Port = 4173, [string]$Browser = '', [string]$Query = '', [switch]$ServeOnly)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = @((Join-Path $here 'app'), (Join-Path $here '../dist')) | Where-Object { Test-Path (Join-Path $_ 'index.html') } | Select-Object -First 1
if (-not $root) { Write-Host '앱 폴더(app)가 없습니다. 압축을 모두 풀었는지 확인하세요.'; exit 1 }
$root = (Resolve-Path $root).Path
$state = Join-Path ([IO.Path]::GetTempPath()) "mukgwang-$Port"
New-Item -ItemType Directory -Force $state | Out-Null
Remove-Item (Join-Path $state 'stop') -ErrorAction SilentlyContinue

# ── 이 기기 안에서만 열리는 작은 서버
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
try { $listener.Start() } catch { Write-Host "포트 $Port 을(를) 열지 못했습니다. 이미 실행 중인지 확인하세요."; exit 1 }
$serve = {
  param($listener, $root)
  $types = @{ '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'; '.wasm' = 'application/wasm'; '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.webp' = 'image/webp'; '.woff2' = 'font/woff2'; '.woff' = 'font/woff' }
  $sep = [IO.Path]::DirectorySeparatorChar
  while ($listener.IsListening) {
    try { $ctx = $listener.GetContext() } catch { break }
    $res = $ctx.Response
    try {
      $rel = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
      if ($rel -eq '' -or $rel.EndsWith('/')) { $rel += 'index.html' }
      $file = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $rel))
      if (-not $file.StartsWith($root + $sep)) { $res.StatusCode = 403 }
      elseif (-not [IO.File]::Exists($file)) { $res.StatusCode = 404 }
      else {
        $ext = [IO.Path]::GetExtension($file).ToLower()
        $res.ContentType = $(if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' })
        $res.Headers.Add('Cache-Control', $(if ($rel.StartsWith('assets/')) { 'public, max-age=31536000, immutable' } else { 'no-cache' }))
        $bytes = [IO.File]::ReadAllBytes($file)
        $res.ContentLength64 = $bytes.Length
        if ($ctx.Request.HttpMethod -ne 'HEAD') { $res.OutputStream.Write($bytes, 0, $bytes.Length) }
      }
    } catch { } finally { try { $res.Close() } catch { } }
  }
}
# 글꼴 조각처럼 한꺼번에 몰리는 요청을 위해 네 갈래로 받는다
$pool = [RunspaceFactory]::CreateRunspacePool(1, 4); $pool.Open()
$workers = 1..4 | ForEach-Object { $w = [PowerShell]::Create(); $w.RunspacePool = $pool; [void]$w.AddScript($serve).AddArgument($listener).AddArgument($root); [void]$w.BeginInvoke(); $w }
Write-Host "묵광  http://localhost:$Port"

try {
  if ($ServeOnly) { while (-not (Test-Path (Join-Path $state 'stop'))) { Start-Sleep -Milliseconds 300 }; return }
  if (-not $Browser) {
    $Browser = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LocalAppData\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  }
  if (-not $Browser) { Write-Host 'Chrome 또는 Edge를 찾지 못했습니다.'; return }
  $profileDir = Join-Path $env:LocalAppData 'Mukgwang\profile'
  $flags = @('--kiosk', "--user-data-dir=`"$profileDir`"", '--no-first-run', '--no-default-browser-check', '--noerrdialogs', '--disable-session-crashed-bubble', '--hide-crash-restore-bubble', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-pinch', '--overscroll-history-navigation=0', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-features=Translate', '--ignore-gpu-blocklist', "http://localhost:$Port/$Query")
  # 지난번에 창만 닫혀 남은 브라우저를 정리한다(이 키오스크의 프로필로 연 것만). 남아 있으면 새 창이 그쪽에 붙어 탭만 늘어난다
  try { Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($profileDir) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep 1 } catch { }
  $nap = 3
  while (-not (Test-Path (Join-Path $state 'stop'))) {
    $t0 = Get-Date
    $p = Start-Process -FilePath $Browser -ArgumentList $flags -PassThru
    Set-Content (Join-Path $state 'pid') $p.Id
    while (-not $p.HasExited) { if (Test-Path (Join-Path $state 'stop')) { [void]$p.CloseMainWindow(); Start-Sleep 2; if (-not $p.HasExited) { $p.Kill() } }; Start-Sleep -Milliseconds 500 }
    if (-not (Test-Path (Join-Path $state 'stop'))) { 
      # 열리자마자 닫히기를 되풀이하면 점점 천천히 연다
      if (((Get-Date) - $t0).TotalSeconds -lt 10) { $nap = [Math]::Min(60, $nap * 2) } else { $nap = 3 }
      Write-Host "브라우저가 닫혀 ${nap}초 뒤 다시 엽니다."
      for ($i = 0; $i -lt $nap -and -not (Test-Path (Join-Path $state 'stop')); $i++) { Start-Sleep 1 }
    }
  }
} finally { $listener.Stop(); $workers | ForEach-Object { $_.Dispose() }; $pool.Close() }
