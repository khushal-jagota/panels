set -eo pipefail
. study/host.sh
host=$CACHE/toolchain/usr/lib/swift/host
cd .study-tools/swiftuiweb/Tools/SwiftUIWebLowering/Sources
swiftc -I "$host" -L "$host" -Xlinker -rpath -Xlinker "$host" -j 2 -O -whole-module-optimization -swift-version 5 -module-name LoweringCore -parse-as-library -emit-module -emit-module-path "$CACHE/LoweringCore.swiftmodule" -emit-library -o "$CACHE/libLoweringCore.so" LoweringCore/*.swift
swiftc -I "$CACHE" -I "$host" -L "$CACHE" -L "$host" -lLoweringCore -Xlinker -rpath -Xlinker "$host" -Xlinker -rpath -Xlinker "$CACHE" -swift-version 5 swiftuiweb-lowering/main.swift -o "$CACHE/bin/lower"
