#!/bin/bash
set -euo pipefail
here=$1 out=$2 system=$3
sudo apt-get install -y -qq genisoimage qemu-utils >/dev/null
sudo chmod 666 /dev/kvm
mkdir seed
cp packages/*.deb seed/regular-staff.deb
cp -r feed seed/
cp "$here/observe" seed/
pw=$(od -An -N10 -tx1 /dev/urandom|tr -d ' ')
if [[ $system == mint* ]]; then
  bash "$here/mint.sh" "$here" "$out" <<<"$pw"
else
  if [[ $system == debian* ]]; then
    base=https://cloud.debian.org/images/cloud/trixie/latest
    image=debian-13-generic-amd64.qcow2
    curl -fsSL --retry 4 --retry-all-errors "$base/SHA512SUMS" |grep " $image$" >sum
    check=sha512sum
  else
    ver=${system#ubuntu}
    ver=${ver%-x11}
    base=https://cloud-images.ubuntu.com/releases/$ver/release
    image=ubuntu-$ver-server-cloudimg-amd64.img
    curl -fsSL --retry 4 --retry-all-errors "$base/SHA256SUMS" |grep "$image$" >sum
    check=sha256sum
  fi
  curl -fsSL --retry 4 --retry-all-errors "$base/$image" -o "$image"
  "$check" -c sum
  qemu-img convert -O raw "$image" disk
  truncate -s 38G disk
  echo 'instance-id: desktop-trial' >seed/meta-data
  printf '%s\n' '#cloud-config' 'users:' '  - name: tester' '    shell: /bin/bash' '    groups: [sudo]' '    lock_passwd: false' "    passwd: $(printf '%s' "$pw" | openssl passwd -6 -stdin)" 'runcmd:' '  - mkdir -p /mnt/source' '  - mount /dev/sr0 /mnt/source' '  - bash /mnt/source/start >/dev/ttyS1 2>&1 || echo SETUP_FAILED >/dev/ttyS1' >seed/user-data
  cp "$here/start" seed/
  genisoimage -quiet -V cidata -J -r -o seed.iso seed
fi
printf '%s' "$pw" | /usr/bin/python3 "$here/drive.py" "$out"
