#!/bin/zsh
# Builds "Popp Vision.app" (the Mac camera + Apple Vision cut-out helper) into mac-helper/build/.
# It is an app bundle so macOS can ask for camera access the first time it runs.
set -e
cd "$(dirname "$0")"
APP="build/Popp Vision.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
swiftc -O -o "$APP/Contents/MacOS/PoppVision" PoppVision/main.swift \
  -framework AVFoundation -framework Vision -framework CoreImage -framework Network
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.poppchains.vision</string>
  <key>CFBundleName</key><string>Popp Vision</string>
  <key>CFBundleExecutable</key><string>PoppVision</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSCameraUsageDescription</key><string>Popp Vision films people for the Popp Chains try-on and cuts them out for background scenes.</string>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
echo "Built $APP"
