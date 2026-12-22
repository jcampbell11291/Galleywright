$ev=Get-WinEvent -FilterHashtable @{LogName='Security';Id=5154,5156,5157,5158,5159;StartTime=$env:AUDIT_T0} -ea 0
"WFP events in all: $($ev.Count)"
$rows=foreach($e in $ev){ $x=[xml]$e.ToXml(); $h=@{}; $x.Event.EventData.Data|%{$h[$_.Name]=$_.'#text'}; [pscustomobject]@{t=$e.TimeCreated.ToUniversalTime().ToString('HH:mm:ss');id=$e.Id;app=($h.Application -split '\\')[-1];path=$h.Application;procid=$h.ProcessID+$h.ProcessId;dir=$h.Direction;src="$($h.SourceAddress):$($h.SourcePort)";dst="$($h.DestAddress):$($h.DestPort)";proto=$h.Protocol} }
"--- by program (all)"; $rows | group app | sort Count -desc | ft Count,Name -auto | Out-String
"--- Galleywright / electron / installer, not to this computer itself"
$mine=$rows | ? { $_.path -match 'galleywright|electron|setup' }
$mine | group app,id,dst | sort Count -desc | ft Count,Name -auto | Out-String -Width 200
"--- anything not loopback"; $mine | ? { $_.id -in 5156,5157 -and $_.dst -notmatch '^(127\.|::1)' } | ft t,id,app,procid,src,dst,proto -auto | Out-String -Width 200
"--- DNS lookups by those programs"
$pids=@{}; Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=$env:AUDIT_T0} -ea 0 | % { $x=[xml]$_.ToXml(); $h=@{}; $x.Event.EventData.Data|%{$h[$_.Name]=$_.'#text'}; if($h.NewProcessName -match 'galleywright|electron'){ $pids[[int]$h.NewProcessId]=$h.NewProcessName } }
"processes seen: $($pids.Count)"
$dns=Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-DNS-Client/Operational';Id=3006;StartTime=$env:AUDIT_T0} -ea 0
"DNS queries in all: $($dns.Count)"
$dns | ? { $pids.ContainsKey([int]$_.ProcessId) } | % { "$($_.TimeCreated.ToUniversalTime().ToString('HH:mm:ss')) pid $($_.ProcessId) $($pids[[int]$_.ProcessId] -replace '.*\\') $($_.Properties[0].Value)" } | group | % { "$($_.Count) $($_.Name)" }
"--- test addresses, by any program"; $dns | ? { $_.Properties[0].Value -match 'example-track|control-galley' } | % { "$($_.TimeCreated.ToUniversalTime().ToString('HH:mm:ss')) pid $($_.ProcessId) $($_.Properties[0].Value)" }
"--- every name looked up"; $dns | % { $_.Properties[0].Value } | group | sort Count -desc | select -first 60 | ft Count,Name -auto | Out-String
foreach($f in 'idle','use'){ "--- netlog $f"; $p="C:\audit\$f-net.json"; if(Test-Path $p){ (Get-Item $p).Length; [regex]::Matches((Get-Content $p -Raw),'(https?|wss?)://[^"\\ ]+') | % Value | group | ft Count,Name -auto | Out-String } }
