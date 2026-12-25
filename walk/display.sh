#!/bin/bash
# Virtual displays: 99 holds the terminal, 98 the browser.
set -eu
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends xvfb openbox xfce4-terminal dbus-x11 fonts-ubuntu fonts-dejavu-core tmux imagemagick x11-xserver-utils >/dev/null
nohup Xvfb :99 -screen 0 1130x700x24 >/dev/null 2>&1 &
nohup Xvfb :98 -screen 0 1440x1000x24 >/dev/null 2>&1 &
sleep 2
DISPLAY=:99 nohup dbus-launch --exit-with-session openbox >/dev/null 2>&1 &
DISPLAY=:98 nohup openbox >/dev/null 2>&1 &
sleep 1
