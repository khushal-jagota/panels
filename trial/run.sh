#!/bin/bash
set -euo pipefail
out=$PWD/pictures
here=$PWD/trial
cd "$RUNNER_TEMP"
sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends rpm qemu-system-x86 seabios tesseract-ocr python3-pil squashfs-tools >/dev/null
system=$1
export SYSTEM=$system
ls -l packages
cp packages/*.rpm regular-staff.rpm
case "$system" in
metadata) bash "$here/metadata" "$out" "$here"; exit;;
life) cd "$GITHUB_WORKSPACE"; bash trial/life.sh; exit;;
fedora45) release=45; build=45-1.4 ;;
fedora44) release=44; build=44-1.7 ;;
*) bash "$here/debian.sh" "$here" "$out" "$system"; exit;;
esac
base=https://dl.fedoraproject.org/pub/fedora/linux/releases/$release/Workstation/x86_64/iso
iso=Fedora-Workstation-Live-$build.x86_64.iso
curl -fsSL --retry 4 --retry-all-errors "$base/Fedora-Workstation-$build-x86_64-CHECKSUM" -o sums
grep "SHA256 ($iso)" sums | tee check
curl -fsSL --retry 4 --retry-all-errors "$base/$iso" -o "$iso"
sha256sum -c check
mkdir cd sq root
sudo mount -o loop,ro "$iso" cd
ls -lh cd/LiveOS
sudo ls -lh cd/boot
sudo mount -o loop,ro cd/LiveOS/squashfs.img sq || sudo unsquashfs -f -no-progress -d sq cd/LiveOS/squashfs.img
ls sq
src=sq
if test -f sq/LiveOS/rootfs.img; then mkdir inner; sudo mount -o loop,ro sq/LiveOS/rootfs.img inner; src=inner; fi
truncate -s 22G disk
mkfs.ext4 -q -F disk
sudo mount -o loop disk root
sudo cp -a "$src"/. root/
sudo ls -lh root/boot; sudo ls -lh cd/boot/x86_64/loader
for part in vmlinuz initrd; do
  path=$(sudo find cd/boot root/boot root/usr/lib/modules -type f \( -iname "$part*" -o -name "$(test "$part" = vmlinuz && echo linux || echo initramfs*)" \) -size +4M -print -quit)
  if test "$part" = initrd && test -z "$path"; then path=$(sudo find cd/boot root/boot -iname "initramfs*" -print -quit); fi
  echo "$path"; sudo cp "$path" "$part"; sudo chmod 644 "$part"
done
mv initrd initrd.img
sudo truncate -s 0 root/etc/fstab
sudo chroot root rpm -q gnome-software nautilus gjs fedora-release-workstation || true
sudo chroot root useradd -m -G wheel tester
pw=$(od -An -N10 -tx1 /dev/urandom|tr -d ' ')
printf 'tester:%s\n' "$pw" |sudo chroot root chpasswd
sudo install -d -o 1000 -g 1000 root/home/tester/Downloads root/home/tester/.config
sudo install -o 1000 -g 1000 -m644 regular-staff.rpm root/home/tester/Downloads/
echo yes|sudo tee root/home/tester/.config/gnome-initial-setup-done >/dev/null
printf '[daemon]\nAutomaticLoginEnable=True\nAutomaticLogin=tester\n'|sudo tee root/etc/gdm/custom.conf >/dev/null
sudo truncate -s 0 root/etc/machine-id
sudo rm -f root/var/lib/dbus/machine-id
sudo ln -s /etc/machine-id root/var/lib/dbus/machine-id
sudo chroot root id tester
sudo chroot root /sbin/setfiles -F /etc/selinux/targeted/contexts/files/file_contexts / >label.log 2>&1 || tail -5 label.log
sudo cp -r feed root/opt/
source "$here/common"
sudo touch root/.autorelabel
sudo umount root
sudo chmod 666 /dev/kvm
printf '%s' "$pw" | /usr/bin/python3 "$here/drive.py" "$out"
