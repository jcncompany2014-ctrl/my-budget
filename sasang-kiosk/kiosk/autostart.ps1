# 로그인하면 묵광이 저절로 켜지게 한다(-Off 로 되돌리기). 화면 꺼짐과 절전도 끈다
param([switch]$Off)
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Mukgwang.lnk'
if ($Off) { Remove-Item $link -ErrorAction SilentlyContinue; Write-Host '자동 실행을 껐습니다.'; return }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$s.TargetPath = Join-Path $here 'start.bat'; $s.WorkingDirectory = $here; $s.WindowStyle = 7; $s.Save()
powercfg /change monitor-timeout-ac 0; powercfg /change standby-timeout-ac 0
Write-Host '자동 실행을 켰습니다. 다음 로그인부터 저절로 열립니다.'
