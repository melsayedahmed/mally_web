#!/usr/bin/env bash
# Host job, UNPRIVILEGED (systemd: mally-host-metrics.timer every 5 minutes, as the system user mally-monitor,
# no capabilities, no Docker, read-only filesystem except its own folder). Reads only world-readable sources:
#   /proc/stat, /proc/meminfo, /proc/loadavg, /proc/uptime, /proc/net/dev, /proc/diskstats, /etc/os-release,
#   uname, the root filesystem's usage and inodes (statfs), and the public certificate's expiry (a TLS handshake
#   to 127.0.0.1:443, as any visitor would).
# Writes $OUT/host.json (the latest reading) and appends a compact line to $OUT/history.jsonl (kept 30 days) for
# the status page, which reads this folder read-only. No secrets, no personal data, no host name, no root.
set -euo pipefail
umask 022
export LC_ALL=C
OUT=${OUT:-/var/lib/mally-monitor/host}
DOMAIN=${DOMAIN:-mally-finance.com}
TLS_HOST=${TLS_HOST:-127.0.0.1:443}
KEEP_DAYS=${KEEP_DAYS:-30}
PROC=${PROC:-/proc}
[ -d "$OUT" ] && [ -w "$OUT" ] || { echo "$OUT is not writable" >&2; exit 1; }
now=$(date -u +%FT%TZ)
t_now=$(date +%s.%N)

# CPU: average since the previous run (busy / total jiffies); the first run samples one second.
read -r _ u n s i w q sq st _ < "$PROC/stat"
busy=$((u + n + s + q + sq + st)); total=$((busy + i + w))
prev="$OUT/.cpu"
if [ -s "$prev" ]; then read -r pb pt < "$prev"; else
  sleep 1; pb=$busy; pt=$total
  read -r _ u n s i w q sq st _ < "$PROC/stat"
  busy=$((u + n + s + q + sq + st)); total=$((busy + i + w))
fi
echo "$busy $total" > "$prev.part" && mv "$prev.part" "$prev"
dt=$((total - pt))
if [ "$dt" -gt 0 ] && [ "$busy" -ge "$pb" ]; then cpu=$(awk -v b=$((busy - pb)) -v t="$dt" 'BEGIN{printf "%.1f", b*100/t}'); else cpu=null; fi

cores=$(nproc 2>/dev/null || echo null)
read -r l1 l5 l15 _ < "$PROC/loadavg"
mem() { awk -v k="$1:" '$1==k{print $2; f=1} END{if(!f) print "null"}' "$PROC/meminfo"; }
read -r up _ < "$PROC/uptime"
# The root filesystem in KiB (total and used as df counts them), and its inodes.
read -r dtotal dused < <(df -P -k / | awk 'NR==2{print $2, $3}')
read -r itotal iused < <(df -P -i / 2>/dev/null | awk 'NR==2{print ($2+0), ($3+0)}' || echo "null null")
[ -n "${itotal:-}" ] || { itotal=null; iused=null; }

# OS release and kernel (no host name).
os_name=$( ( . /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-}" ) || true)
os=$(jq -nc --arg n "$os_name" --arg k "$(uname -r 2>/dev/null || true)" --arg a "$(uname -m 2>/dev/null || true)" \
  '{name:(if $n=="" then null else $n end), kernel:(if $k=="" then null else $k end), arch:(if $a=="" then null else $a end)}')

# Network: physical interfaces only (not lo or the containers' virtual ones), rates since the previous run.
prev_net="$OUT/.net"
cur_net=$(awk -F'[: ]+' 'NR>2 { sub(/^ +/, ""); split($0, a, /[: ]+/); n=a[1];
  if (n ~ /^(lo|docker|br-|veth|virbr|cni|flannel|tun|tap|wg)/) next;
  print n, a[2], a[10], a[4]+a[12], a[5]+a[13] }' "$PROC/net/dev")
net=$(awk -v t="$t_now" -v prevfile="$prev_net" '
  BEGIN { while ((getline l < prevfile) > 0) { split(l, p, " "); if (p[1] == "T") pt = p[2]; else { prx[p[1]]=p[2]; ptx[p[1]]=p[3]; perr[p[1]]=p[4]; pdrop[p[1]]=p[5] } } }
  { name=$1; rx=$2; tx=$3; err=$4; drop=$5; dt=t-pt
    rxb="null"; txb="null"; np="null"
    if (pt != "" && dt > 0 && (name in prx) && rx >= prx[name] && tx >= ptx[name]) {
      rxb=sprintf("%.0f", (rx-prx[name])/dt); txb=sprintf("%.0f", (tx-ptx[name])/dt)
      np=(err+drop) - (perr[name]+pdrop[name]); if (np < 0) np=0 }
    printf "%s{\"name\":\"%s\",\"rx_bytes\":%s,\"tx_bytes\":%s,\"rx_bps\":%s,\"tx_bps\":%s,\"errors\":%s,\"drops\":%s,\"new_problems\":%s}", sep, name, rx, tx, rxb, txb, err, drop, np; sep="," }
  BEGIN { printf "[" } END { printf "]" }' <<<"$cur_net")
{ echo "T $t_now"; echo "$cur_net"; } > "$prev_net.part" && mv "$prev_net.part" "$prev_net"

# Disk I/O: whole disks only (not partitions), throughput and busy time since the previous run.
prev_io="$OUT/.io"
cur_io=$(awk '$3 ~ /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme[0-9]+n[0-9]+)$/ { print $3, $6, $10, $13 }' "$PROC/diskstats")
diskio=$(awk -v t="$t_now" -v prevfile="$prev_io" '
  BEGIN { while ((getline l < prevfile) > 0) { split(l, p, " "); if (p[1] == "T") pt = p[2]; else { pr[p[1]]=p[2]; pw[p[1]]=p[3]; pb[p[1]]=p[4] } } }
  { name=$1; dt=t-pt; rb="null"; wb="null"; ut="null"
    if (pt != "" && dt > 0 && (name in pr) && $2 >= pr[name] && $3 >= pw[name] && $4 >= pb[name]) {
      rb=sprintf("%.0f", ($2-pr[name])*512/dt); wb=sprintf("%.0f", ($3-pw[name])*512/dt)
      u=($4-pb[name])/(dt*10); if (u > 100) u=100; ut=sprintf("%.1f", u) }
    printf "%s{\"name\":\"%s\",\"read_bps\":%s,\"write_bps\":%s,\"util_pct\":%s}", sep, name, rb, wb, ut; sep="," }
  BEGIN { printf "[" } END { printf "]" }' <<<"$cur_io")
{ echo "T $t_now"; echo "$cur_io"; } > "$prev_io.part" && mv "$prev_io.part" "$prev_io"

# Certificate: notAfter of what the public address serves (nginx in front of Caddy).
cert='{"not_after":null,"days_left":null,"error":"unreadable"}'
if end=$(timeout 10 openssl s_client -connect "$TLS_HOST" -servername "$DOMAIN" </dev/null 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null); then
  end=${end#notAfter=}
  if es=$(date -u -d "$end" +%s 2>/dev/null); then
    cert=$(jq -nc --arg na "$(date -u -d "@$es" +%FT%TZ)" --argjson d $(( (es - $(date -u +%s)) / 86400 )) '{not_after:$na, days_left:$d, error:null}')
  fi
fi

line=$(jq -nc \
  --arg at "$now" --argjson cpu "$cpu" --argjson cores "$cores" \
  --argjson l1 "$l1" --argjson l5 "$l5" --argjson l15 "$l15" \
  --argjson mt "$(mem MemTotal)" --argjson ma "$(mem MemAvailable)" --argjson swt "$(mem SwapTotal)" --argjson swf "$(mem SwapFree)" \
  --argjson dt "$dtotal" --argjson du "$dused" --argjson it "$itotal" --argjson iu "$iused" --argjson up "${up%.*}" \
  --argjson cert "$cert" --argjson os "$os" --argjson net "$net" --argjson io "$diskio" \
  '{v:2, checked_at:$at, os:$os, cpu_pct:$cpu, cores:$cores, load:[$l1,$l5,$l15], mem_total_kb:$mt, mem_available_kb:$ma,
    swap_total_kb:$swt, swap_free_kb:$swf, disk_total_kb:$dt, disk_used_kb:$du, inodes_total:$it, inodes_used:$iu,
    net:$net, disk_io:$io, uptime_s:$up, cert:$cert}')
echo "$line" > "$OUT/host.json.part" && mv "$OUT/host.json.part" "$OUT/host.json"
# The history keeps what the charts draw (totals across interfaces and disks), not the whole reading.
jq -c '{checked_at, cpu_pct, load1:.load[0],
    mem_pct:(if .mem_total_kb and .mem_available_kb and .mem_total_kb > 0 then ((.mem_total_kb - .mem_available_kb) * 1000 / .mem_total_kb | round / 10) else null end),
    disk_pct:(if .disk_total_kb > 0 then (.disk_used_kb * 1000 / .disk_total_kb | round / 10) else null end),
    net_rx_bps:(if (.net | length) > 0 and all(.net[]; .rx_bps != null) then ([.net[].rx_bps] | add) else null end),
    net_tx_bps:(if (.net | length) > 0 and all(.net[]; .tx_bps != null) then ([.net[].tx_bps] | add) else null end),
    disk_read_bps:(if (.disk_io | length) > 0 and all(.disk_io[]; .read_bps != null) then ([.disk_io[].read_bps] | add) else null end),
    disk_write_bps:(if (.disk_io | length) > 0 and all(.disk_io[]; .write_bps != null) then ([.disk_io[].write_bps] | add) else null end),
    disk_util_pct:(if (.disk_io | length) > 0 and all(.disk_io[]; .util_pct != null) then ([.disk_io[].util_pct] | max) else null end)}' <<<"$line" >> "$OUT/history.jsonl"

# Keep KEEP_DAYS of history (checked once an hour; ISO timestamps compare as text).
if [ "$(date -u +%M)" -lt 5 ] || [ ! -s "$OUT/history.jsonl" ]; then
  cutoff=$(date -u -d "-${KEEP_DAYS} days" +%FT%TZ)
  jq -c --arg c "$cutoff" 'select(.checked_at >= $c)' "$OUT/history.jsonl" > "$OUT/history.jsonl.part" 2>/dev/null \
    && mv "$OUT/history.jsonl.part" "$OUT/history.jsonl" || rm -f "$OUT/history.jsonl.part"
fi
echo "ok cpu=${cpu}% load=${l1} disk_used_kb=${dused}"
