$ErrorActionPreference='Continue'
$inst="$env:LOCALAPPDATA\Programs\galleywright\Galleywright.exe"
function Listen($tag){ $ids=(Get-Process Galleywright -ea 0).Id; "PIDS $tag $ids"; if($ids){ Get-NetTCPConnection -OwningProcess $ids -ea 0 | ft LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess -auto | Out-String; Get-NetUDPEndpoint -OwningProcess $ids -ea 0 | ft LocalAddress,LocalPort,OwningProcess -auto | Out-String } }
"T0 $((Get-Date).ToUniversalTime().ToString('o'))"
$s=(Get-ChildItem dist\*Setup*.exe)[0].FullName
Start-Process $s -ArgumentList '/S' -Wait
"INSTALLED $(Test-Path $inst) $((Get-Date).ToUniversalTime().ToString('o'))"; Get-ChildItem "$env:LOCALAPPDATA\Programs" | select Name
if(-not (Test-Path $inst)){ $inst=(Get-ChildItem "$env:LOCALAPPDATA\Programs" -Recurse -Filter Galleywright.exe)[0].FullName; $inst }
Start-Process $inst -ArgumentList '--log-net-log=C:\audit\idle-net.json'
Start-Sleep 20; Listen 'idle-start'
Start-Sleep ([int]$env:IDLE_MIN*60); Listen 'idle-end'
(Get-Process Galleywright | ? MainWindowHandle -ne 0) | % { $_.CloseMainWindow() }; Start-Sleep 5; Get-Process Galleywright -ea 0 | Stop-Process -Force
"IDLE-END $((Get-Date).ToUniversalTime().ToString('o'))"
Start-Process $inst -ArgumentList '--remote-debugging-port=9333','--log-net-log=C:\audit\use-net.json'
Start-Sleep 12; node audit/drive.mjs; Listen 'use'
Get-Process Galleywright -ea 0 | Stop-Process -Force
"MCP $((Get-Date).ToUniversalTime().ToString('o'))"
node audit/mcp.mjs $inst
"END $((Get-Date).ToUniversalTime().ToString('o'))"
