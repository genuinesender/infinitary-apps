#!/bin/bash
# host.sh DEB CLAUDE_TGZ_FOLDER (root): what one disposable machine needs, once. Everything in the lab is made up.
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq systemd-oomd xvfb sqlite3 > /tmp/apt.log 2>&1 || { tail -5 /tmp/apt.log; exit 1; }
apt-get install -y -qq "$(realpath "$1")" > /tmp/deb.log 2>&1 || { tail -5 /tmp/deb.log; exit 1; }
# The hosted image points every user at its own user's settings folders; a made-up user must not inherit them.
cat /etc/environment | cut -d= -f1 | tr '\n' ' '; echo 'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"' > /etc/environment
systemctl reload dbus; systemctl daemon-reload; systemctl restart systemd-oomd
mkdir -p /opt/lab /var/lab; cp "$(dirname "$0")"/*.py /opt/lab/; cp -r "$(dirname "$0")/stand-in/." /opt/lab/
install -m 755 "$(find "$2" -name claude -type f | head -1)" /opt/lab/claude
install -m 755 "$(command -v node)" /opt/lab/node
uname -r; systemctl --version | head -1; free -m; swapon --show; df -h / /mnt | cat
echo "oomd: $(systemctl is-active systemd-oomd)"; dpkg-query -W infinitary systemd-oomd
cat /usr/lib/systemd/system/user@.service.d/*oomd* /usr/lib/systemd/system/-.slice.d/*oomd* /usr/lib/systemd/oomd.conf.d/* 2>/dev/null || true
