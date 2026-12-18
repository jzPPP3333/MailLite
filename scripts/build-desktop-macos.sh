#!/bin/sh
# 构建并打包 MailLite macOS 桌面应用 (.app 及可选 .dmg / 本机 /Applications 同步热更新)
# 用法:
#   ./scripts/build-desktop-macos.sh [full|lite] [arm64|amd64] [vX.Y.Z] [--dmg] [--reload-installed] [--install-app]
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

EDITION="full"
ARCH="$(go env GOARCH)"
VERSION="$(sed -n 's/^var version = "\(v[^"]*\)"/\1/p' cmd/mailbox-hub/main.go | head -n 1)"
MAKE_DMG=0
RELOAD_INSTALLED=0
INSTALL_APP=0
POS_IDX=0
for arg in "$@"; do
  case "$arg" in
    --dmg)
      MAKE_DMG=1
      ;;
    --reload-installed)
      RELOAD_INSTALLED=1
      ;;
    --install-app)
      INSTALL_APP=1
      ;;
    --*)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
    *)
      POS_IDX=$((POS_IDX + 1))
      case "$POS_IDX" in
        1) EDITION="$arg" ;;
        2) ARCH="$arg" ;;
        3) VERSION="$arg" ;;
      esac
      ;;
  esac
done

VER_NUM="${VERSION#v}"
BUILD_TAGS=""
APP_NAME="MailLite"
EXEC_NAME="MailLite"
BUNDLE_ID="com.maillite.desktop"
ARTIFACT_PREFIX="MailLite-Full"

if [ "$EDITION" = "lite" ]; then
  BUILD_TAGS="-tags lite"
  APP_NAME="MailLite OnlyIn"
  EXEC_NAME="MailLite-OnlyIn"
  BUNDLE_ID="com.maillite.onlyin"
  ARTIFACT_PREFIX="MailLite-OnlyIn"
fi

if [ "${SKIP_WEB_BUILD:-0}" = "1" ]; then
  echo "==> Reusing freshly built frontend (${EDITION}) ..."
else
  echo "==> Building frontend (${EDITION}) ..."
  if [ "$EDITION" = "lite" ]; then
    (cd web && npm run build:lite)
  else
    (cd web && npm run build)
  fi
fi

TRASH_SEQ=0
move_to_trash() {
  for p in "$@"; do
    if [ -e "$p" ] || [ -L "$p" ]; then
      trash_dir="${HOME:-/tmp}/.Trash"
      mkdir -p "$trash_dir"
      base="$(basename -- "$p")"
      TRASH_SEQ=$((TRASH_SEQ + 1))
      mv "$p" "${trash_dir}/maillite_build_${base}_$$_$(date +%s)_${TRASH_SEQ}"
    fi
  done
}

OUT_DIR="${ROOT_DIR}/desktop/dist"
APP_BUNDLE="${OUT_DIR}/${EXEC_NAME}.app"
TMP_BUNDLE="${APP_BUNDLE}.tmp.$$"
mkdir -p "${OUT_DIR}"
mkdir -p "${TMP_BUNDLE}/Contents/MacOS" "${TMP_BUNDLE}/Contents/Resources"

echo "==> Compiling Wails v3 macOS binary (${EDITION} / ${ARCH} / ${VERSION}) ..."
(
  cd "${ROOT_DIR}/desktop"
  CGO_ENABLED=1 GOOS=darwin GOARCH="${ARCH}" \
    go build ${BUILD_TAGS} -trimpath \
    -ldflags="-s -w -X main.version=${VERSION}" \
    -o "${TMP_BUNDLE}/Contents/MacOS/${EXEC_NAME}" .
)

if [ "$EDITION" = "lite" ]; then
  echo "==> Auditing Lite desktop binary for zero outbound modules ..."
  if strings "${TMP_BUNDLE}/Contents/MacOS/${EXEC_NAME}" | grep -Eq "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)"; then
    echo "ERROR: Lite desktop binary contains unexpected outbound symbols!" >&2
    move_to_trash "${TMP_BUNDLE}"
    exit 1
  fi
  echo "    [OK] CLEAN: zero non-IMAP outbound symbols in Lite desktop binary"
fi

cp "${ROOT_DIR}/desktop/build/icons/appicon.icns" "${TMP_BUNDLE}/Contents/Resources/appicon.icns"

cat > "${TMP_BUNDLE}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>${EXEC_NAME}</string>
  <key>CFBundleIconFile</key>
  <string>appicon.icns</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VER_NUM}</string>
  <key>CFBundleVersion</key>
  <string>${VER_NUM}</string>
  <key>LSMinimumSystemVersion</key>
  <string>11.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
    <key>NSAllowsArbitraryLoadsInWebContent</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

# 优先使用显式传入的 CODESIGN_IDENTITY；未指定时自动探测本机有效 Developer ID Application 或 Apple Development 证书指纹（40位 SHA-1），无可用证书回退 ad-hoc (-)
SIGN_ID="${CODESIGN_IDENTITY:-}"
SIGN_SOURCE="env"
if [ -z "$SIGN_ID" ]; then
  SIGN_SOURCE="auto"
  if command -v security >/dev/null 2>&1; then
    IDENTITIES="$(security find-identity -v -p codesigning 2>/dev/null || true)"
    SIGN_ID="$(printf '%s\n' "$IDENTITIES" | awk '/"Developer ID Application/ { print $2; exit }')"
    if [ -z "$SIGN_ID" ]; then
      SIGN_ID="$(printf '%s\n' "$IDENTITIES" | awk '/"Apple Development/ { print $2; exit }')"
    fi
    if [ -n "$SIGN_ID" ] && ! printf '%s' "$SIGN_ID" | grep -Eq '^[0-9A-Fa-f]{40}$'; then
      SIGN_ID=""
    fi
  fi
fi
if [ -z "$SIGN_ID" ]; then
  SIGN_ID="-"
  SIGN_SOURCE="adhoc"
fi

if command -v codesign >/dev/null 2>&1; then
  if [ "$SIGN_ID" != "-" ]; then
    echo "==> Signing App Bundle with developer certificate (${SIGN_SOURCE}) ..."
    if ! codesign --force --deep --sign "$SIGN_ID" "${TMP_BUNDLE}"; then
      if [ "$SIGN_SOURCE" = "env" ]; then
        echo "ERROR: codesign failed with explicit CODESIGN_IDENTITY" >&2
        move_to_trash "${TMP_BUNDLE}"
        exit 1
      fi
      echo "WARN: Developer certificate signing failed, falling back to ad-hoc signature (-)" >&2
      SIGN_ID="-"
      codesign --force --deep --sign - "${TMP_BUNDLE}"
    fi
  else
    echo "==> Signing App Bundle with ad-hoc signature (-) ..."
    codesign --force --deep --sign - "${TMP_BUNDLE}"
  fi
fi

move_to_trash "${APP_BUNDLE}"
mv "${TMP_BUNDLE}" "${APP_BUNDLE}"

echo "==> Built macOS App Bundle: ${APP_BUNDLE}"
du -sh "${APP_BUNDLE}"

INSTALLED_APP="/Applications/${APP_NAME}.app"
INSTALLED_BIN="${INSTALLED_APP}/Contents/MacOS/${EXEC_NAME}"
if [ "$INSTALL_APP" -eq 1 ] || { [ "$RELOAD_INSTALLED" -eq 1 ] && [ -d "${INSTALLED_APP}" ]; }; then
  echo "==> Syncing desktop app bundle to ${INSTALLED_APP} ..."
  WAS_RUNNING=0
  if pgrep -f "^${INSTALLED_BIN}( |$)" >/dev/null 2>&1; then
    WAS_RUNNING=1
  fi
  INSTALLED_TMP="/Applications/.${EXEC_NAME}.app.tmp.$$"
  move_to_trash "${INSTALLED_TMP}"
  cp -R "${APP_BUNDLE}" "${INSTALLED_TMP}"
  if command -v codesign >/dev/null 2>&1; then
    if ! codesign --force --deep --sign "$SIGN_ID" "${INSTALLED_TMP}" >/dev/null 2>&1; then
      codesign --force --deep --sign - "${INSTALLED_TMP}" >/dev/null 2>&1 || true
    fi
  fi
  if [ "$WAS_RUNNING" -eq 1 ]; then
    osascript -e "tell application id \"${BUNDLE_ID}\" to quit" >/dev/null 2>&1 || true
    q=0
    while pgrep -f "^${INSTALLED_BIN}( |$)" >/dev/null 2>&1 && [ "$q" -lt 25 ]; do
      if [ "$q" -eq 5 ]; then
        pkill -TERM -f "^${INSTALLED_BIN}( |$)" >/dev/null 2>&1 || true
      fi
      sleep 0.2
      q=$((q + 1))
    done
  fi
  move_to_trash "${INSTALLED_APP}"
  mv "${INSTALLED_TMP}" "${INSTALLED_APP}"
  echo "    [OK] Updated ${INSTALLED_APP} (previous bundle archived to ~/.Trash)"
  if [ "$WAS_RUNNING" -eq 1 ] || [ "$INSTALL_APP" -eq 1 ] || [ "$RELOAD_INSTALLED" -eq 1 ]; then
    if [ "$WAS_RUNNING" -eq 1 ]; then
      sleep 0.4
    fi
    if ! launchctl asuser "$(id -u)" open -g "${INSTALLED_APP}" >/dev/null 2>&1; then
      sleep 0.5
      if ! open -g -n "${INSTALLED_APP}" >/dev/null 2>&1; then
        nohup "${INSTALLED_BIN}" >/dev/null 2>&1 </dev/null &
      fi
    fi
    echo "    [OK] Relaunched ${INSTALLED_APP} in background"
  fi
fi

if [ "$MAKE_DMG" -eq 1 ] && command -v hdiutil >/dev/null 2>&1; then
  DMG_ARCH="${ARCH}"
  if [ "$DMG_ARCH" = "amd64" ]; then
    DMG_ARCH="x64"
  fi
  DMG_PATH="${OUT_DIR}/${ARTIFACT_PREFIX}-${VERSION}-macos-${DMG_ARCH}.dmg"
  STAGING="${OUT_DIR}/.dmg-staging-${EDITION}-${ARCH}"
  move_to_trash "${STAGING}" "${DMG_PATH}"
  mkdir -p "${STAGING}"
  cp -R "${APP_BUNDLE}" "${STAGING}/${APP_NAME}.app"
  ln -s /Applications "${STAGING}/Applications"
  hdiutil create -volname "${APP_NAME} ${VERSION}" \
    -srcfolder "${STAGING}" \
    -ov -format UDZO \
    "${DMG_PATH}" >/dev/null
  move_to_trash "${STAGING}"
  echo "==> Built macOS DMG: ${DMG_PATH}"
  ls -lh "${DMG_PATH}"
fi
