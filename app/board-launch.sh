#!/bin/sh
set -eu
[ "${1:-}" != "--autostart" ] || sleep 8
export DISPLAY=:0 XAUTHORITY=/home/pi/.Xauthority XDG_RUNTIME_DIR=/run/user/1000
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
cd /home/pi/paper-companion-v2
exec 9>kiosk.lock
flock -n 9 || exit 0
systemctl --user start paper-companion-v2.service
attempt=0
until curl -fsS http://127.0.0.1:8060/api/health >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 20 ] || exit 1
    sleep 1
done
exec chromium-browser --user-data-dir=/home/pi/.config/paper-companion-v2-browser --kiosk --no-first-run --no-default-browser-check --disable-session-crashed-bubble --disable-gpu --disable-dev-shm-usage --disable-translate --autoplay-policy=no-user-gesture-required --remote-debugging-address=127.0.0.1 --remote-debugging-port=9234 http://127.0.0.1:8060/
