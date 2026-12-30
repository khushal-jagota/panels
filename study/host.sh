# Source from the checkout root in a limited unit, before build.sh or watch.py.
export CACHE="${CACHE:-$HOME/.cache/phone-m01w7up0}"
export PATH="$CACHE/toolchain/usr/bin:$CACHE/bin:$PATH"
export XDG_CACHE_HOME="$CACHE/cache"
export SWIFTPM_MAX_CONCURRENT_OPERATIONS=2
if [[ -d "$CACHE/lib/usr/lib/x86_64-linux-gnu" ]]; then
    export LD_LIBRARY_PATH="$CACHE/lib/usr/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
