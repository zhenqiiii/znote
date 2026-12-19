#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .build/cache
swiftc -module-cache-path .build/cache native/Folder.swift tests/Files.swift -o .build/FileTests
.build/FileTests
