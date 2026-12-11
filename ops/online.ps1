# Runs the online server and the Cloudflare quick tunnel as hidden background processes (no
# window, nothing in the taskbar; stop them with "stop" below or in Task Manager).
#   online.ps1 start    start both (skips what is already running), print the public link
#   online.ps1 stop     stop both
#   online.ps1 status   show what is running and the current link
#   online.ps1 admin    open the administrator's page (this computer only)
param([ValidateSet("start", "stop", "status", "admin")] [string] $Action = "status")

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Packages = Join-Path $Root "packages"
$Logs = Join-Path $PSScriptRoot "logs"
$LinkFile = Join-Path $Logs "current-link.txt"
$Node = (Get-Command node).Source
$Cloudflared = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
$Port = 8787
$AdminPort = 8790
$AdminToken = Join-Path $Packages "server/data/admin-token.txt"

function Get-ServerProcess {
	Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
		Where-Object { $_.CommandLine -like "*server/dist/src/main.js*" }
}
function Get-TunnelProcess {
	Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" |
		Where-Object { $_.CommandLine -like "*localhost:$Port*" -or $_.CommandLine -like "*127.0.0.1:$Port*" }
}
function Save-OldLog([string] $name) {
	$path = Join-Path $Logs $name
	if (Test-Path $path) {
		Move-Item $path (Join-Path $Logs ($name + ".prev")) -Force
	}
}

function Start-Online {
	New-Item -ItemType Directory -Force $Logs | Out-Null
	if (Get-ServerProcess) {
		Write-Host "游戏服务器已经在运行"
	} else {
		Save-OldLog "server.log"; Save-OldLog "server-error.log"
		Start-Process -FilePath $Node -ArgumentList "server/dist/src/main.js" -WorkingDirectory $Packages `
			-WindowStyle Hidden -RedirectStandardOutput (Join-Path $Logs "server.log") `
			-RedirectStandardError (Join-Path $Logs "server-error.log")
		Start-Sleep -Seconds 2
		if (-not (Get-ServerProcess)) {
			throw "游戏服务器没能启动，请看 $Logs\server-error.log"
		}
		Write-Host "游戏服务器已在后台启动"
	}
	if (Get-TunnelProcess) {
		Write-Host "隧道已经在运行"
	} else {
		# http2 (TCP) instead of the default QUIC (UDP): QUIC kept timing out through the local proxy.
		Save-OldLog "tunnel.log"
		Remove-Item $LinkFile -ErrorAction SilentlyContinue
		Start-Process -FilePath $Cloudflared `
			-ArgumentList "tunnel", "--protocol", "http2", "--url", "http://127.0.0.1:$Port", "--logfile", "`"$(Join-Path $Logs 'tunnel.log')`"" `
			-WindowStyle Hidden
		Write-Host "隧道已在后台启动，正在等待公网地址…"
		$link = $null
		for ($i = 0; $i -lt 40 -and -not $link; $i++) {
			Start-Sleep -Seconds 1
			$log = Join-Path $Logs "tunnel.log"
			if (Test-Path $log) {
				$match = Select-String -Path $log -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" | Select-Object -First 1
				if ($match) { $link = $match.Matches[0].Value }
			}
		}
		if ($link) {
			Set-Content -Path $LinkFile -Value $link -Encoding utf8
		} else {
			Write-Host "40 秒内没拿到地址，请看 $Logs\tunnel.log"
		}
	}
	Show-Status
}

function Stop-Online {
	$found = $false
	foreach ($p in @(Get-TunnelProcess) + @(Get-ServerProcess)) {
		if ($p) {
			Stop-Process -Id $p.ProcessId -Force
			$found = $true
		}
	}
	Remove-Item $LinkFile -ErrorAction SilentlyContinue
	if ($found) { Write-Host "已停止游戏服务器和隧道" } else { Write-Host "没有在运行" }
}

function Show-Status {
	$server = Get-ServerProcess
	$tunnel = Get-TunnelProcess
	Write-Host ("游戏服务器: " + $(if ($server) { "运行中 (PID $($server.ProcessId))" } else { "未运行" }))
	Write-Host ("隧道:       " + $(if ($tunnel) { "运行中 (PID $($tunnel.ProcessId))" } else { "未运行" }))
	if ($tunnel -and (Test-Path $LinkFile)) {
		Write-Host ""
		Write-Host ("发给朋友的地址: " + (Get-Content $LinkFile -Raw).Trim())
	}
}

function Open-Admin {
	if (-not (Get-ServerProcess) -or -not (Test-Path $AdminToken)) {
		Write-Host "游戏服务器没在运行，先双击 start-online.cmd"
		return
	}
	$secret = (Get-Content $AdminToken -Raw).Trim()
	# The secret goes after "#": browsers never send that part to any server or put it in logs.
	Start-Process "http://127.0.0.1:$AdminPort/#$secret"
	Write-Host "已在浏览器打开管理后台 (只有这台电脑能打开)"
}

switch ($Action) {
	"start" { Start-Online }
	"stop" { Stop-Online }
	"status" { Show-Status }
	"admin" { Open-Admin }
}
