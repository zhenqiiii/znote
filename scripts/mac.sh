#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
app=Znote.app
res="$app/Contents/Resources"
mkdir -p .build/cache release "$app/Contents/MacOS" "$res/web" "$res/samples"
for arch in arm64 x86_64; do
  swiftc -O -module-cache-path .build/cache -target "$arch-apple-macosx14.0" native/Folder.swift native/main.swift -o ".build/Znote-$arch"
done
lipo -create .build/Znote-arm64 .build/Znote-x86_64 -output .build/Znote
lipo .build/Znote -verify_arch arm64 x86_64
iconutil -c icns .build/Znote.iconset -o "$res/Znote.icns"
cp native/Info.plist "$app/Contents/"
for field in CFBundleShortVersionString CFBundleVersion; do
  plutil -replace "$field" -string "$version" "$app/Contents/Info.plist"
done
# Don't modify the inode of a running executable.
cp .build/Znote "$app/Contents/MacOS/Znote.new"
mv "$app/Contents/MacOS/Znote.new" "$app/Contents/MacOS/Znote"
cp dist/index.html dist/app.js dist/app.css dist/app.js.LEGAL.txt "$res/web/"
cp -R samples/ "$res/samples/"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
ditto -c -k --keepParent "$app" "release/Znote-v$version-macOS-universal.zip"
echo "已生成 $PWD/$app 和 release/Znote-v$version-macOS-universal.zip"
