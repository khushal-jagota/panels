#!/bin/bash
# Makes the runner look like a fresh Ubuntu 24.04 desktop account to the person "sam".
set -eu
sudo cp /etc/environment /tmp/environment.kept
echo 'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games:/snap/bin"' | sudo tee /etc/environment >/dev/null
echo '127.0.1.1 my-pc' | sudo tee -a /etc/hosts >/dev/null
sudo hostnamectl set-hostname my-pc
# The desktop ISO holds neither of these (its manifest). gh and node are extras of the runner.
sudo DEBIAN_FRONTEND=noninteractive apt-get remove -y -qq curl git git-man git-lfs gh nodejs >/dev/null 2>&1 || true
# The runner adds a newer Git from a PPA. A normal Ubuntu has only its own.
grep -lriE 'git-core|github|nodesource' /etc/apt/sources.list.d | xargs -r sudo rm -f
sudo apt-get update -qq; apt-cache policy git | head -4
sudo rm -f /etc/skel/.bash_profile /etc/skel/.bash_login; ls -a /etc/skel
sudo mv /usr/local/bin /opt/runner-local-bin; sudo mkdir /usr/local/bin
sudo useradd --create-home --shell /bin/bash --groups sudo sam
echo "sam:$1" | sudo chpasswd
sudo touch /home/sam/.hushlogin /home/sam/.sudo_as_admin_successful; sudo chown -R sam: /home/sam
sudo mkdir -p "$(dirname /home/sam/x)"
for c in curl git gh node npm python3 wget; do printf '%s: ' $c; sudo -u sam env -i PATH=/usr/local/bin:/usr/bin:/bin sh -c "command -v $c || echo absent"; done
