#!/bin/bash
# Packs the Postgres of its maker again, without the programs and libraries that Panels does not ship.
# GNU Readline is one of them, because its license (GPL) asks more than the others. No file changes,
# so the signatures of the Mac programs stay good. Runs on Linux.
# Use: repack_postgres.sh <archive of the maker> <new archive>
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar xzf "$1" -C "$work" --strip-components=1
cd "$work"
find bin -type f ! -name createdb ! -name dropdb ! -name initdb ! -name pg_config ! -name pg_ctl \
  ! -name pg_dump ! -name pg_isready ! -name pg_restore ! -name postgres -delete
shopt -s nullglob
rm -rf lib/libreadline.* lib/libncursesw.* lib/libpanelw.* lib/libtinfo.* \
  lib/libdb-* lib/libsqlite3.* lib/libexpat.* lib/libffi.* lib/libbz2.* lib/libnsl.* lib/libtirpc.* \
  lib/libcrypt.* lib/libuuid.* lib/libmpdec.* lib/python3* lib/libpython* lib/Python lib/*plpython3* \
  lib/libLLVM.* lib/libunwind.* lib/llvmjit* lib/bitcode share/extension/*plpython3* share/psqlrc.sample
rm -rf dependency-notices/{libreadline8,libncursesw6,libtinfo6,libdb5.3,libsqlite3-0,libexpat1}_* \
  dependency-notices/{libffi8,libbz2-1.0,libnsl2,libtirpc3,libcrypt1,libuuid1,libpython3.11}_* \
  dependency-notices/{readline,sqlite,mpdecimal,python@3.13,llvm@16}
cd "$OLDPWD"
tar --create --sort=name --mtime='2020-01-01 00:00:00Z' --owner=0 --group=0 --numeric-owner \
  --directory "$work" --transform 's,^\.,postgresql,' . | gzip --no-name --best > "$2"
