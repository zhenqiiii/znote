#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build/cache
for suite in Files Restart; do
  swiftc -module-cache-path .build/cache native/Folder.swift native/AppData.swift native/Updates.swift \
    native/Desktop.swift native/Wheel.swift "tests/$suite.swift" -o ".build/${suite}Tests"
  ".build/${suite}Tests"
done
swiftc -module-cache-path .build/cache native/Wheel.swift tests/Scrolling.swift -o .build/ScrollingTests
.build/ScrollingTests
