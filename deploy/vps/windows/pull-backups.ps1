# Mally: pull the encrypted backups and the monitor status from the VPS to this Windows machine.
# Runs daily (Task Scheduler: "Mally backup pull"). Every new file is test-decrypted with the private
# key that exists only here, its SHA-256 compared with the server's record, and the plaintext deleted
# again; only the encrypted files are kept. Problems (pull, decrypt, checksum, or a monitor alert on
# the server) are written to pull.log and raised as a Windows Application event (source MallyBackup).
# Nothing is ever deleted on the server or here.
param(
  [string]$Server = 'root@213.199.62.206',
  [string]$SshKey = "$env:USERPROFILE\.ssh\mally_vps",
  [string]$PrivateKey = "$env:USERPROFILE\mally-backup-keys\backup-private.pem",
  [string]$Dest = "$env:USERPROFILE\mally-backups\offsite",
  [string]$OpenSsl = 'C:\Program Files\Git\usr\bin\openssl.exe'
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$log = Join-Path $Dest 'pull.log'
$problems = @()
function Log($m) { Add-Content -Path $log -Value ("{0:u} {1}" -f (Get-Date).ToUniversalTime(), $m) }
$ssh = @('-i', $SshKey, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=30')

try {
  & scp @ssh -q -r "${Server}:/var/backups/mally/encrypted/daily" "${Server}:/var/backups/mally/encrypted/weekly" "${Server}:/var/backups/mally/encrypted/monthly" $Dest
  if ($LASTEXITCODE -ne 0) { throw "scp exited $LASTEXITCODE" }
  & scp @ssh -q "${Server}:/var/lib/mally-monitor/status.json" (Join-Path $Dest 'status.json')
} catch { $problems += "pull failed: $($_.Exception.Message)" }

$verified = Join-Path $Dest 'verified.txt'
if (-not (Test-Path $verified)) { New-Item -ItemType File -Path $verified | Out-Null }
$done = Get-Content $verified
foreach ($f in Get-ChildItem -Path $Dest -Recurse -Filter *.cms) {
  $name = $f.Name
  if ($done -contains $name) { continue }
  $tmp = Join-Path $env:TEMP ("mally-verify-" + [guid]::NewGuid().ToString() + '.dump')
  try {
    & $OpenSsl cms -decrypt -binary -inform DER -inkey $PrivateKey -in $f.FullName -out $tmp
    if ($LASTEXITCODE -ne 0) { throw 'decrypt failed' }
    $want = ((Get-Content ($f.FullName -replace '\.cms$', '.sha256')) -split '\s+')[0]
    $got = (Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower()
    if ($want -ne $got) { throw 'sha256 mismatch' }
    $head = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($tmp)[0..4])
    if ($head -ne 'PGDMP') { throw 'not a pg_dump archive' }
    Add-Content -Path $verified -Value $name; $done += $name
    Log "verified $name"
  } catch { $problems += "$name : $($_.Exception.Message)" }
  finally { if (Test-Path $tmp) { Remove-Item -Force $tmp } }
}

$statusFile = Join-Path $Dest 'status.json'
if (Test-Path $statusFile) {
  $s = Get-Content $statusFile -Raw | ConvertFrom-Json
  if ($s.state -ne 'ok') { $problems += "server monitor: $($s.problems -join '; ')" }
}
if ($problems.Count) {
  foreach ($p in $problems) { Log "PROBLEM $p" }
  try { & eventcreate /T ERROR /ID 900 /L APPLICATION /SO MallyBackup /D ("Mally: " + ($problems -join ' | ')) | Out-Null } catch { }
  exit 1
}
Log "ok: $((Get-ChildItem -Path $Dest -Recurse -Filter *.cms).Count) encrypted files, all verified"
