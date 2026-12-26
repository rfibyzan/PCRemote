# Puts a release folder together: <Out>\PCRemote with PCRemote.exe, HOW-TO.txt and runtime\.
# Used by .github/workflows/release.yml and by runtime/agent-rs/tests/updatetest.mjs.
param(
  [Parameter(Mandatory = $true)][string]$Tag,
  [Parameter(Mandatory = $true)][string]$Ffmpeg,
  [string]$Out = "dist"
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$agent = Join-Path $repo "runtime\agent"
$to = Join-Path $Out "PCRemote"
$toAgent = Join-Path $to "runtime\agent"
foreach ($f in "PCRemote.exe", "HOW-TO.txt", "runtime\agent\pcremote-agent.exe", "runtime\agent\audio\PCRemoteAudio.exe", "runtime\agent\autostart\PCRemoteStart.exe") {
  if (-not (Test-Path -LiteralPath (Join-Path $repo $f))) { throw "$f is missing, build it first" }
}
New-Item -ItemType Directory -Force "$toAgent\src" | Out-Null
Copy-Item (Join-Path $repo "PCRemote.exe"), (Join-Path $repo "HOW-TO.txt") $to
# Not the Node agent (src, node_modules, package*.json).
Get-ChildItem -LiteralPath $agent | Where-Object { $_.Name -notin "src", "node_modules", "package.json", "package-lock.json", "version.txt", "pcremote-agent.old.exe" } | Copy-Item -Destination $toAgent -Recurse
# PC Remote up to 1.7 refuses an update without this file.
Copy-Item (Join-Path $repo "runtime\agent-rs\assets\index.js") "$toAgent\src\index.js"
Set-Content "$toAgent\version.txt" $Tag -NoNewline
Copy-Item -LiteralPath $Ffmpeg "$to\runtime\ffmpeg.exe"
"folder: {0:N1} MB" -f ((Get-ChildItem $to -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
