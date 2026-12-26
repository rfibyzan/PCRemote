# PC Remote: Explorer "Send to" helper (written by the agent, port {{port}}).
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Paths)
$ErrorActionPreference = 'Stop'
function Say($text) {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($text, 'PC Remote') | Out-Null
}
if (-not $Paths -or $Paths.Count -eq 0) { exit 0 }
$body = [System.Text.Encoding]::UTF8.GetBytes((@{ paths = @($Paths) } | ConvertTo-Json -Compress))
try {
  $r = Invoke-RestMethod -Uri 'http://127.0.0.1:{{port}}/api/send-files' -Method Post -Headers @{ 'x-pcremote' = '1' } -ContentType 'application/json; charset=utf-8' -Body $body -TimeoutSec 10
  if (-not $r.ok) { Say ('Tidak terkirim: ' + $r.error) }
} catch {
  Say 'PC Remote belum berjalan atau HP tidak tersambung.'
}
