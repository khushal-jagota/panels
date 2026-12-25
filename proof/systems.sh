#!/bin/bash
# Throwaway: load the Node and native files of the public Linux home in other systems, and measure sizes.
set -uo pipefail
W=$(mktemp -d); cd "$W"
B=https://github.com/khushal-jagota/panels/releases/download
curl -fsSL $B/installation-files/newest.json -o n.json
TAG=$(python3 -c "import json;s=json.load(open('n.json'))['source_run'];print('server-%s-%s-%s'%(s['source_sha'],s['run_id'],s['run_attempt']))")
for f in app mac-home; do
  mkdir -p $f/p; t=$(date +%s%N); curl -fsSL $B/$TAG/$f.zip -o $f.zip; echo "$f download $(( ($(date +%s%N)-t)/1000000 )) ms, $(stat -c%s $f.zip) bytes"
  unzip -q $f.zip -d $f; A=$(ls $f/*.tar.gz); t=$(date +%s%N); tar -xzf $A -C $f/p; echo "$f unpack $(( ($(date +%s%N)-t)/1000000 )) ms, $(du -sm $f/p | cut -f1) MB on disk, $(find $f/p -type f | wc -l) files"
  echo "largest parts of $f:"; du -m --max-depth=3 $f/p | sort -rn | head -22
  gzip -dc $A > $f.tar; for c in 'zstd -19 -T0' 'xz -6 -T0'; do echo "$f with $c: $($c -c $f.tar | wc -c)"; done; rm $f.tar
done
P=$W/app/p
echo "== newest symbol versions that the files ask of the system"
find $P -type f \( -name '*.node' -o -name '*.so*' -o -path '*/bin/*' \) | while read -r f; do file -b "$f" | grep -q ELF && objdump -T "$f" 2>/dev/null | grep -oE '(GLIBC|GLIBCXX|CXXABI)_[0-9.]+' | sort -uV | awk -F_ '{m[$1]=$2} END{for(k in m) printf "%s_%s ",k,m[k]}' | sed "s|$| ${f#$P/}|"; done | sort -u
cat > load.sh <<'X'
. /etc/os-release; printf '%s | %s | ' "$PRETTY_NAME" "$ID ${VERSION_ID:-rolling}"
N=/p/node/bin/node; v=$($N --version 2>&1 | tail -1); printf 'node %s | ' "$v"
ok=0; bad=''
for f in $(find /p -name '*.node'); do case $f in *musl*|*darwin*|*win32*|*arm64*) continue;; esac
  if out=$($N -e "process.dlopen({exports:{}}, '$f')" 2>&1); then ok=$((ok+1)); else bad="$bad ${f##*/}: $(echo "$out" | grep -m1 Error | cut -c1-140);"; fi; done
echo "native files loaded $ok | failed:${bad:- none}"
X
for i in ubuntu:24.04 ubuntu:26.04 ubuntu:22.04 debian:12 debian:13 fedora:latest archlinux:latest opensuse/tumbleweed linuxmintd/mint22-amd64 rockylinux/rockylinux:10; do
  docker run --rm --network none -v $P:/p:ro -v $W/load.sh:/load.sh:ro $i sh /load.sh 2>&1 | grep -v -i '^unable\|pull\|digest\|status' || echo "$i did not run"
  docker image rm $i >/dev/null 2>&1
done
