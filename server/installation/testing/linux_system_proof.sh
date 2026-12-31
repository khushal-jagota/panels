#!/bin/bash
# Installs, restarts and updates a home in a real virtual machine, on a throwaway GitHub runner.
# prepare_qualification.py puts the two packages in $FIRST_INSTALL_ROOT first.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'This proof needs a throwaway hosted runner'; exit 1; }
system=$1
source=$(cd "$(dirname "$0")/../../.." && pwd)
work="$RUNNER_TEMP/vm"
evidence="$FIRST_INSTALL_ROOT/evidence"
mkdir -p "$work" "$evidence"
cd "$work"

if [ "$system" = ubuntu-22.04 ]; then
  # Too old. Its own Python stops the install, and with a newer Python the C library does.
  refused() {
    local words=$1; shift
    if "$@" >refusal.log 2>&1; then cat refusal.log; exit 1; fi
    cat refusal.log
    grep -q "$words" refusal.log
  }
  refused 'too old for Regular Staff. Its Python is 3.10' /usr/bin/python3 "$source/scripts/regular_staff_install.py" home
  refused 'too old: glibc 2.35. Regular Staff needs glibc 2.39' env PYTHONPATH="$source/scripts" python3 -c '
import json, os, pathlib, regular_staff_install
build = json.loads(pathlib.Path(os.environ["FIRST_INSTALL_ROOT"], "build/server/linux-publication-build.json").read_text())
regular_staff_install._get = lambda *_, **__: os._exit(0)  # A download is a failed proof.
regular_staff_install.download_release({"manifest": build["manifest"], "artifact_id": 1}, "home", pathlib.Path("."))'
  refused 'C library of this server is too old: glibc 2.35' sudo sh "$source/scripts/regular_staff_server_setup.sh"
  if id panels; then exit 1; fi
  echo 'Everything passed on ubuntu-22.04.'
  exit
fi

fedora=https://dl.fedoraproject.org/pub/fedora/linux/releases
note=tested
phases='install restart update'
case "$system" in
  ubuntu-24.04) image=https://cloud-images.ubuntu.com/releases/24.04/release/ubuntu-24.04-server-cloudimg-amd64.img ;;
  ubuntu-26.04) image=https://cloud-images.ubuntu.com/releases/26.04/release/ubuntu-26.04-server-cloudimg-amd64.img ;;
  debian-13) image=https://cloud.debian.org/images/cloud/trixie/latest/debian-13-generic-amd64.qcow2 ;;
  fedora-44) image=$fedora/44/Cloud/x86_64/images/Fedora-Cloud-Base-Generic-44-1.7.x86_64.qcow2 phases="$phases selinux" ;;
  fedora-45) image=$fedora/45/Cloud/x86_64/images/Fedora-Cloud-Base-Generic-45-1.4.x86_64.qcow2 phases="$phases programs server_setup selinux" ;;
  mint-22.3) image=https://mirrors.edge.kernel.org/linuxmint/stable/22.3/linuxmint-22.3-xfce-64bit.iso phases="$phases programs" ;;
  arch) image=https://geo.mirror.pkgbuild.com/images/latest/Arch-Linux-x86_64-cloudimg.qcow2 note=untested ;;
  *) echo "Unknown system: $system"; exit 1 ;;
esac

sudo chmod 666 /dev/kvm
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils squashfs-tools >/dev/null
curl --proto '=https' -fsSL --retry 3 --output image "$image"
sha256sum image | tee "$evidence/image.sha256"
ssh-keygen -q -t ed25519 -N '' -f key
start=()
if [ "$system" = mint-22.3 ]; then
  # The official image has only a desktop installer. This is the system that the installer copies.
  echo '45a835b5dddaf40e84d776549e0b19b3fbd49673b6cc6434ebddbfcd217df776  image' | sha256sum --check
  mkdir iso disk
  sudo mount -o loop,ro image iso
  cp iso/casper/vmlinuz iso/casper/initrd* .
  truncate -s 40G disk.raw
  mkfs.ext4 -q disk.raw
  sudo mount -o loop disk.raw disk
  sudo unsquashfs -q -n -f -d disk iso/casper/filesystem.squashfs
  sudo umount iso
  sudo rm image
  sudo mv disk/etc/resolv.conf disk/etc/resolv.conf.kept
  sudo cp -L /etc/resolv.conf disk/etc/resolv.conf
  for place in dev proc sys; do sudo mount --bind "/$place" "disk/$place"; done
  sudo chroot disk sh -euc '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends openssh-server >/dev/null
    ssh-keygen -A
    useradd --create-home --shell /bin/bash box
    echo "box ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/box
    echo "/dev/vda / ext4 defaults 0 1" >/etc/fstab
    systemctl enable ssh
    printf "[connection]\nid=wired\ntype=ethernet\n[ipv4]\nmethod=auto\n" >/etc/NetworkManager/system-connections/wired.nmconnection
    chmod 600 /etc/NetworkManager/system-connections/wired.nmconnection'
  sudo install -d -m 700 -o "$(sudo chroot disk id -u box)" -g "$(sudo chroot disk id -g box)" disk/home/box/.ssh
  sudo install -m 600 -o "$(sudo chroot disk id -u box)" -g "$(sudo chroot disk id -g box)" key.pub disk/home/box/.ssh/authorized_keys
  sudo mv disk/etc/resolv.conf.kept disk/etc/resolv.conf
  for place in dev proc sys; do sudo umount "disk/$place"; done
  sudo umount disk
  start=(-drive file=disk.raw,if=virtio,format=raw -kernel vmlinuz -initrd "$(ls initrd*)" -append 'root=/dev/vda rw console=ttyS0')
else
  qemu-img create -q -f qcow2 -b image -F qcow2 disk.qcow2 40G
  printf '#cloud-config\nusers:\n  - name: box\n    shell: /bin/bash\n    sudo: "ALL=(ALL) NOPASSWD:ALL"\n    ssh_authorized_keys: ["%s"]\n' "$(cat key.pub)" >user-data
  printf 'instance-id: proof\nlocal-hostname: proof\n' >meta-data
  cloud-localds seed.img user-data meta-data
  start=(-drive file=disk.qcow2,if=virtio -drive file=seed.img,if=virtio,format=raw)
fi
qemu-system-x86_64 -enable-kvm -cpu host -smp 4 -m 8G -display none -serial "file:$evidence/console.log" \
  -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22 "${start[@]}" &
machine=$!
trap 'kill "$machine" 2>/dev/null || true' EXIT

options=(-i key -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ServerAliveInterval=15)
inside() { ssh -p 2222 "${options[@]}" box@127.0.0.1 "$@"; }
# Only the greeting of the SSH server. A login would start the services of the user.
answers() { timeout 5 bash -c 'exec 3<>/dev/tcp/127.0.0.1/2222; read -r line <&3; [[ $line == SSH* ]]' 2>/dev/null; }
wait_for() {
  for _ in $(seq 150); do if "$@"; then return; fi; sleep 2; done
  tail -n 40 "$evidence/console.log"; echo "Waited too long for: $*"; exit 1
}
wait_for answers
wait_for inside true
inside 'if command -v cloud-init >/dev/null; then cloud-init status --wait; fi; sudo loginctl show-user box --property=Linger; mkdir -p proof/source' || true
tar -c -C "$FIRST_INSTALL_ROOT" build/server feed predecessor.sha candidate.sha | inside tar -x -C proof
tar -c -C "$source" scripts server/environments/release/testing server/installation/testing/linux_system_guest.py | inside tar -x -C proof/source
guest() { echo "::group::$system: $*"; inside python3 proof/source/server/installation/testing/linux_system_guest.py "$@" 2>&1 | tee -a "$evidence/$system.log"; echo '::endgroup::'; }
for phase in $phases; do
  case "$phase" in
    install) guest install "$note" ;;
    restart)
      before=$(inside cat /proc/sys/kernel/random/boot_id)
      inside sudo systemctl reboot || true
      sleep 15
      wait_for answers
      sleep 60
      [ "$(inside cat /proc/sys/kernel/random/boot_id)" != "$before" ]
      guest restarted ;;
    *) guest "$phase" ;;
  esac
done
echo "Everything passed on $system."
