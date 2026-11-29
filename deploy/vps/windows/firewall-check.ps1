# Mally: check the server's exposure FROM OUTSIDE (this Windows machine), before and after the Docker firewall
# (scripts/docker-firewall.sh, security audit 2026-11-29 M4). Read-only: it only opens TCP connections and HTTPS
# requests, like any visitor. It does not probe SSH (fail2ban counts unfinished SSH connections, and the firewall
# never touches SSH: it is in INPUT, not in Docker's FORWARD path).
#
#   powershell -File deploy\vps\windows\firewall-check.ps1                     # :3000 expected open (ALLOW_PORTS=3000)
#   powershell -File deploy\vps\windows\firewall-check.ps1 -Port3000 Closed    # after Tamleha confirmed it is not public
#
# Exit 0 when everything is as expected; 1 otherwise (each line says what and why).
param(
  [string]$Ip = '213.199.62.206',
  [ValidateSet('Open', 'Closed')][string]$Port3000 = 'Open',
  [int]$TimeoutMs = 4000
)
$ErrorActionPreference = 'Stop'
$bad = 0
function Report($ok, $what) { if ($ok) { Write-Host "  ok    $what" } else { Write-Host "  FAIL  $what"; $script:bad++ } }

function Test-Tcp($port) {
  $c = New-Object System.Net.Sockets.TcpClient
  try { return $c.ConnectAsync($Ip, $port).Wait($TimeoutMs) -and $c.Connected } catch { return $false } finally { $c.Close() }
}
function Get-Status($url) {
  $r = [System.Net.HttpWebRequest]::Create($url)
  $r.AllowAutoRedirect = $false; $r.Timeout = 15000; $r.Method = 'GET'; $r.UserAgent = 'mally-firewall-check'
  try { $res = $r.GetResponse(); $code = [int]$res.StatusCode; $res.Close(); return $code }
  catch [System.Net.WebException] { if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode } return 0 }
}
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

Write-Host "Sites (through the host's nginx, must be unchanged):"
$s = Get-Status 'https://mally-finance.com/api/health'; Report ($s -eq 200) "Mally API health https://mally-finance.com/api/health -> $s (want 200)"
$s = Get-Status 'https://mally-finance.com/'; Report ($s -eq 200) "Mally web https://mally-finance.com/ -> $s (want 200)"
$s = Get-Status 'https://www.mally-finance.com/'; Report ($s -ge 200 -and $s -lt 400) "www https://www.mally-finance.com/ -> $s (want 2xx/3xx)"
$s = Get-Status 'https://tamleha.213-199-62-206.sslip.io/'; Report ($s -ge 200 -and $s -lt 400) "Tamleha https://tamleha.213-199-62-206.sslip.io/ -> $s (want 2xx/3xx)"
$s = Get-Status "http://$Ip/"; Report ($s -ge 200 -and $s -lt 400) "Tamleha by IP http://$Ip/ -> $s (want 2xx/3xx)"

Write-Host "Ports from the internet:"
foreach ($p in 80, 443) { Report (Test-Tcp $p) "tcp/$p open (nginx)" }
$open3000 = Test-Tcp 3000
Report ($open3000 -eq ($Port3000 -eq 'Open')) ("tcp/3000 " + $(if ($open3000) { 'open' } else { 'closed' }) + " (want $($Port3000.ToLower()); Tamleha frontend published by Docker)")
# Never meant to be public: container ports, the database, Redis, Caddy's admin port, the loopback-only web port.
foreach ($p in 2019, 4000, 5432, 6379, 8000, 8080) { Report (-not (Test-Tcp $p)) "tcp/$p closed" }

if ($bad) { Write-Host "$bad check(s) FAILED"; exit 1 }
Write-Host 'all as expected'
