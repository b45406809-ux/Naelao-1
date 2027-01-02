#!/bin/sh
set -eu
# Cloudflare's HTTPS interception presents its own certificate. The system store covers most apps; Chromium reads
# the user's NSS database.
CA=/etc/cloudflare/certs/cloudflare-containers-ca.crt
export HOME=/home/desktop
as_desktop() { setpriv --reuid=10001 --regid=10001 --clear-groups --no-new-privs "$@"; }
if [ -r "$CA" ]; then
  install -m 0644 "$CA" /usr/local/share/ca-certificates/cloudflare-containers-ca.crt
  update-ca-certificates >/dev/null
  as_desktop mkdir -p "$HOME/.pki/nssdb"
  as_desktop certutil -d "sql:$HOME/.pki/nssdb" -N --empty-password
  as_desktop certutil -d "sql:$HOME/.pki/nssdb" -A -t C,, -n cloudflare -i "$CA"
fi
export DISPLAY=:99
as_desktop Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp &
as_desktop mkdir -p "$HOME/.fluxbox"
as_desktop cp /app/menu "$HOME/.fluxbox/menu"
# A plain background: without one fluxbox opens a wallpaper error window.
printf 'background: flat\nbackground.color: #3a3d45\n' | as_desktop tee "$HOME/.fluxbox/overlay" >/dev/null
i=0; until xdpyinfo >/dev/null 2>&1; do i=$((i+1)); [ "$i" -lt 100 ] || exit 1; sleep 0.1; done
as_desktop fluxbox >/tmp/fluxbox.log 2>&1 &
# --no-sandbox: the container is the boundary (one bot's own virtual machine, thrown away when it stops).
as_desktop chromium --no-sandbox --no-first-run --no-default-browser-check --disable-gpu --disable-dev-shm-usage \
  --test-type --password-store=basic --user-data-dir=/home/desktop/browser --remote-debugging-port=9222 --window-position=0,0 --window-size=1280,775 about:blank >/tmp/chromium.log 2>&1 &
cd /app && exec setpriv --reuid=10001 --regid=10001 --clear-groups --no-new-privs node /app/server.mjs
