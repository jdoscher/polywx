#!/usr/bin/env bash
# Install polywx on a Debian desktop machine (re-runnable; run as root from the checkout):
#   - a system service running the polywx server as SERVICE_USER on 127.0.0.1:8180 (state + cache in /var/lib/polywx)
#   - for DESKTOP_USER: a GNOME autostart entry that opens polywx fullscreen in its own Chromium profile at login
# wxterm's collectors must already run (POLYWX_WXTERM_DIR, default /opt/wxterm).
#   sudo DESKTOP_USER=$USER ADMIN_USERS="$USER" scripts/install.sh [--no-autostart]
# ADMIN_USERS (space-separated) get the gifs folder as ~/gifs; it defaults to the desktop user.
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="$(pwd)"
SERVICE_USER="${SERVICE_USER:-polywx}"
DESKTOP_USER="${DESKTOP_USER:-$(loginctl list-sessions --no-legend | awk '$4=="seat0"{print $3; exit}')}"
DATA=/var/lib/polywx
WXTERM_DIR="${POLYWX_WXTERM_DIR:-/opt/wxterm}"
[[ $EUID -eq 0 ]] || { echo "run as root"; exit 1; }
for pkg in chromium ffmpeg; do command -v $pkg >/dev/null || apt-get install -y $pkg; done

id "$SERVICE_USER" >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin -d "$DATA" "$SERVICE_USER"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 2775 "$DATA" "$DATA/requests" "$DATA/gifs"
# admins get the gifs folder as ~/gifs (and can read state); ADMIN_USERS defaults to the desktop user
for u in ${ADMIN_USERS:-$DESKTOP_USER}; do
  id "$u" >/dev/null 2>&1 || continue
  usermod -aG "$SERVICE_USER" "$u"
  h=$(getent passwd "$u" | cut -d: -f6)
  [[ -e "$h/gifs" && ! -L "$h/gifs" ]] || ln -sfn "$DATA/gifs" "$h/gifs"
done
# terrain grids built during testing are worth keeping
for c in /home/*/.local/share/polywx/terrain-*.json; do [[ -f "$c" ]] && cp -n "$c" "$DATA/"; done
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA"

cat > /etc/systemd/system/polywx.service <<EOF
[Unit]
Description=polywx server (web app + proxy to the wxterm collectors)
After=network-online.target docker.service
Wants=network-online.target

[Service]
User=$SERVICE_USER
WorkingDirectory=$DIR/server
Environment=POLYWX_DATA=$DATA
Environment=POLYWX_WXTERM_DIR=$WXTERM_DIR
ExecStart=/usr/bin/python3 -m polywx
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q polywx
systemctl restart polywx

if [[ "${1:-}" != --no-autostart && -n "$DESKTOP_USER" ]]; then
  home=$(getent passwd "$DESKTOP_USER" | cut -d: -f6)
  install -d -o "$DESKTOP_USER" -g "$DESKTOP_USER" "$home/.config/autostart"
  # The background flags keep the page running when another window covers it, so state changes, GIFs and MCP
  # screenshots still work (Chromium otherwise freezes a hidden page's timers).
  cat > "$home/.config/autostart/polywx.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=polywx
Comment=Full-screen weather display (Alt+F4 closes it)
Icon=$DIR/web/icon.svg
Categories=Utility;
Exec=sh -c 'sleep 4; exec chromium --ozone-platform=wayland --user-data-dir=$home/.local/share/polywx/chromium --kiosk --no-first-run --noerrdialogs --disable-session-crashed-bubble --disable-infobars --password-store=basic --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --app=http://127.0.0.1:8180/'
X-GNOME-Autostart-enabled=true
EOF
  chown "$DESKTOP_USER:$DESKTOP_USER" "$home/.config/autostart/polywx.desktop"
  # the same entry without the start delay, so polywx can be reopened from Activities after Alt+F4
  install -d -o "$DESKTOP_USER" -g "$DESKTOP_USER" "$home/.local/share/applications"
  sed -e "s/sleep 4; //" -e "/X-GNOME-Autostart-enabled/d" "$home/.config/autostart/polywx.desktop" > "$home/.local/share/applications/polywx.desktop"
  chown "$DESKTOP_USER:$DESKTOP_USER" "$home/.local/share/applications/polywx.desktop"
  # launchers: pinned to the dash, and an icon in ~/Desktop (shown when a desktop-icons extension is on)
  bus="unix:path=/run/user/$(id -u "$DESKTOP_USER")/bus"
  as_user() { sudo -u "$DESKTOP_USER" env XDG_RUNTIME_DIR="/run/user/$(id -u "$DESKTOP_USER")" DBUS_SESSION_BUS_ADDRESS="$bus" "$@"; }
  if [[ -S "/run/user/$(id -u "$DESKTOP_USER")/bus" ]]; then
    favs=$(as_user gsettings get org.gnome.shell favorite-apps 2>/dev/null || echo "@as []")
    if [[ "$favs" != *polywx.desktop* ]]; then
      new=$(python3 -c 'import ast,sys; f=ast.literal_eval(sys.argv[1].replace("@as ","")); f.insert(0,"polywx.desktop"); print(f)' "$favs")
      as_user gsettings set org.gnome.shell favorite-apps "$new"
    fi
    desk=$(as_user xdg-user-dir DESKTOP 2>/dev/null || echo "$home/Desktop")
  else
    echo "note: $DESKTOP_USER isn't logged in; pin polywx to the dash from Activities"
    desk="$home/Desktop"
  fi
  install -d -o "$DESKTOP_USER" -g "$DESKTOP_USER" "$desk"
  install -m 755 -o "$DESKTOP_USER" -g "$DESKTOP_USER" "$home/.local/share/applications/polywx.desktop" "$desk/polywx.desktop"
  as_user gio set "$desk/polywx.desktop" metadata::trusted true 2>/dev/null || true
  echo "autostart: $home/.config/autostart/polywx.desktop"
fi
# After resume the page reloads itself when it notices the clock jump; if it is too frozen to notice, this hook
# relaunches the window a minute later (scripts/wake-check.sh leaves a window the user closed alone).
install -d /usr/lib/systemd/system-sleep
cat > /usr/lib/systemd/system-sleep/polywx <<EOF
#!/bin/sh
[ "\$1" = post ] && systemd-run --no-block --collect --on-active=60 /usr/bin/bash $DIR/scripts/wake-check.sh >/dev/null 2>&1
exit 0
EOF
chmod 755 /usr/lib/systemd/system-sleep/polywx
sleep 1
systemctl --no-pager --lines=0 status polywx | head -3
ln -sf "$DIR/scripts/polywxctl.sh" /usr/local/bin/polywxctl
echo "control: polywxctl (POLYWX_DATA=$DATA for 'status')"
