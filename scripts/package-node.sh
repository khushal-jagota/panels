#!/bin/bash -e
# Use the official archive even if the runner has cached another build.
version=$(cat .node-version)
case "$(uname -sm)" in
  'Linux x86_64') target=linux-x64 ;;
  'Darwin arm64') target=darwin-arm64 ;;
  *) echo 'Unsupported package builder' >&2; exit 1 ;;
esac
archive=node-v$version-$target.tar.xz
directory=$(mktemp -d "${RUNNER_TEMP:?}/package-node.XXXXXXXX")
checksums=$PWD/scripts/package-node.sha256
cd "$directory"
curl --fail --silent --show-error --retry 3 "https://nodejs.org/dist/v$version/$archive" -o "$target.tar.xz"
grep -F "  $target.tar.xz" "$checksums" | shasum -a 256 --check -
tar -xf "$target.tar.xz" --strip-components=1
actual=$(bin/node --version)
echo "Package builder uses $actual on $target"
test "$actual" = "v$version"
echo "$directory/bin" >> "${GITHUB_PATH:?}"
