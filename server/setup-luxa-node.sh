#!/usr/bin/env bash
set -euo pipefail

# Isolated 30 GB partition (loopback image) on /mnt/hdd320 for experiments & web terminal
# Leaves ~247 GB of /mnt/hdd320 untouched for validator nodes.

IMG_PATH="/mnt/hdd320/experiments.img"
MOUNT_DIR="/mnt/experiments"
APP_DIR="$MOUNT_DIR/ibc-terminal"
SERVICE_USER="ibcterm"

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  sudo useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi

if [ ! -f "$IMG_PATH" ]; then
  echo "Creating 30 GB isolated loopback disk at $IMG_PATH..."
  sudo fallocate -l 30G "$IMG_PATH"
  sudo mkfs.ext4 -F "$IMG_PATH"
fi

sudo mkdir -p "$MOUNT_DIR"
if ! mountpoint -q "$MOUNT_DIR"; then
  sudo mount -o loop "$IMG_PATH" "$MOUNT_DIR"
fi

if ! grep -q "$IMG_PATH" /etc/fstab; then
  echo "$IMG_PATH $MOUNT_DIR ext4 loop,nofail 0 0" | sudo tee -a /etc/fstab >/dev/null
fi

sudo mkdir -p "$APP_DIR/scripts" "$APP_DIR/server" "$APP_DIR/cache"
sudo chown -R "$SERVICE_USER:$SERVICE_USER" "$MOUNT_DIR"
sudo chmod 750 "$MOUNT_DIR"

sudo tee /etc/systemd/system/ibc-terminal.service >/dev/null <<EOF
[Unit]
Description=LUXA IBC Rescue Isolated Web Terminal Backend
After=network.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/python3 $APP_DIR/server/terminal_server.py
Restart=always
RestartSec=5
Environment=IBC_TERM_HOST=127.0.0.1
Environment=IBC_TERM_PORT=8787

# Hard isolation from /home/luxa and validator keys + immutable code dirs
ProtectHome=yes
ProtectSystem=strict
ReadOnlyPaths=$APP_DIR/server $APP_DIR/scripts
ReadWritePaths=$APP_DIR/cache
NoNewPrivileges=yes
PrivateTmp=yes
MemoryMax=512M
CPUQuota=50%

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now ibc-terminal.service
sudo systemctl status ibc-terminal.service --no-pager
