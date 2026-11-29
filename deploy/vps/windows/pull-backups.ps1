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
  # Encrypted event dumps (pre-deploy / pre-migration), archived by backup-retention.sh before their plaintext is deleted.
  # The folder exists only once the retention job has run; its absence is not a problem.
  & ssh @ssh $Server 'test -d /var/backups/mally/encrypted/events'
  if ($LASTEXITCODE -eq 0) {
    & scp @ssh -q -r "${Server}:/var/backups/mally/encrypted/events" $Dest
    if ($LASTEXITCODE -ne 0) { throw "scp (events) exited $LASTEXITCODE" }
  }
  # Encrypted copies of the application keys (scripts/app-secrets.sh escrow): without MFA_ENCRYPTION_KEY, accounts
  # using two-step verification can only be reset. Present once the keys were generated.
  & ssh @ssh $Server 'test -d /var/backups/mally/encrypted/keys'
  if ($LASTEXITCODE -eq 0) {
    & scp @ssh -q -r "${Server}:/var/backups/mally/encrypted/keys" $Dest
    if ($LASTEXITCODE -ne 0) { throw "scp (keys) exited $LASTEXITCODE" }
  }
  & scp @ssh -q "${Server}:/var/lib/mally-monitor/status.json" (Join-Path $Dest 'status.json')
} catch { $problems += "pull failed: $($_.Exception.Message)" }

# Audit log anchors (scripts/audit-anchor.sh): the off-server copy of the tamper evidence. The server's file may only
# GROW: every line already kept here must still be the same, in the same place. A changed or missing earlier line means
# the anchors (and so the audit logs) were rewritten on the server; the copy here is kept as it was.
$anchors = Join-Path $Dest 'audit-anchors.jsonl'
$incoming = Join-Path $Dest 'audit-anchors.incoming.jsonl'
$pulled = $false
try { & scp @ssh -q "${Server}:/var/lib/mally-monitor/audit-anchors.jsonl" $incoming 2>$null; $pulled = ($LASTEXITCODE -eq 0) } catch { $pulled = $false }
# (Absent until audit-anchor.sh is installed on the server: nothing to compare yet.)
if ($pulled -and (Test-Path $incoming)) {
  $old = @(if (Test-Path $anchors) { Get-Content $anchors } else { @() })
  $new = @(Get-Content $incoming)
  $rewritten = $new.Count -lt $old.Count
  for ($i = 0; -not $rewritten -and $i -lt $old.Count; $i++) { if ($old[$i] -ne $new[$i]) { $rewritten = $true } }
  if ($rewritten) {
    $keep = Join-Path $Dest ("audit-anchors.server-{0:yyyyMMdd-HHmmss}.jsonl" -f (Get-Date))
    Move-Item -Force $incoming $keep
    $problems += "AUDIT ANCHORS REWRITTEN on the server (kept: $keep; trusted copy unchanged: $anchors)"
  } else {
    Move-Item -Force $incoming $anchors
    Log "audit anchors: $($new.Count) ($($new.Count - $old.Count) new)"
  }
}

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
    if ($f.Directory.Name -eq 'keys') {
      # Two lines, exactly the escrowed keys (their values are never printed or logged).
      $lines = @(Get-Content $tmp)
      if ($lines.Count -ne 2 -or $lines[0] -notmatch '^SECURITY_LOG_SECRET=.{32,}$' -or $lines[1] -notmatch '^MFA_ENCRYPTION_KEY=[0-9a-fA-F]{64}$') { throw 'not a key escrow file' }
      Remove-Variable lines
    } else {
      $head = [System.Text.Encoding]::ASCII.GetString([System.IO.File]::ReadAllBytes($tmp)[0..4])
      if ($head -ne 'PGDMP') { throw 'not a pg_dump archive' }
    }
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
