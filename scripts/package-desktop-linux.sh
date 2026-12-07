#!/bin/sh
# 构建并打包 MailLite Linux 桌面端 (.deb 及 .tar.gz 便携包)
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT_DIR="$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)"
cd "$ROOT_DIR"

EDITION="${1:-full}"
VERSION="${2:-$(sed -n 's/^var version = "\(v[^"]*\)"/\1/p' cmd/mailbox-hub/main.go | head -n 1)}"
VER_NUM="${VERSION#v}"
ARCH="$(dpkg --print-architecture 2>/dev/null || echo amd64)"

BUILD_TAGS=""
PKG_NAME="maillite-desktop"
APP_NAME="MailLite"
BIN_NAME="maillite-desktop"
PREFIX="MailLite-Full"
WM_CLASS="com.maillite.desktop"

if [ "$EDITION" = "lite" ]; then
  BUILD_TAGS="-tags lite"
  PKG_NAME="maillite-lite-desktop"
  APP_NAME="MailLite Lite"
  BIN_NAME="maillite-lite-desktop"
  PREFIX="MailLite-Lite"
  WM_CLASS="com.maillite.desktop.lite"
fi

if [ "$EDITION" = "lite" ]; then
  (cd web && npm run build:lite)
else
  (cd web && npm run build)
fi

OUT_DIR="${ROOT_DIR}/desktop/dist"
mkdir -p "${OUT_DIR}"

(
  cd "${ROOT_DIR}/desktop"
  CGO_ENABLED=1 go build ${BUILD_TAGS} -trimpath \
    -ldflags="-s -w -X main.version=${VERSION}" \
    -o "${OUT_DIR}/${BIN_NAME}" .
)

if [ "$EDITION" = "lite" ]; then
  if strings "${OUT_DIR}/${BIN_NAME}" | grep -Eq "(translate\.google|api\.telegram\.org|api\.day\.app|net/smtp)"; then
    echo "ERROR: Lite Linux desktop binary contains unexpected outbound symbols!" >&2
    exit 1
  fi
fi

# 1. 构建标准 .deb 安装包
DEB_ROOT="${OUT_DIR}/.deb-${EDITION}"
rm -rf "${DEB_ROOT}"
mkdir -p "${DEB_ROOT}/DEBIAN" \
  "${DEB_ROOT}/usr/bin" \
  "${DEB_ROOT}/usr/share/applications" \
  "${DEB_ROOT}/usr/share/icons/hicolor/512x512/apps"

cp "${OUT_DIR}/${BIN_NAME}" "${DEB_ROOT}/usr/bin/${BIN_NAME}"
chmod 0755 "${DEB_ROOT}/usr/bin/${BIN_NAME}"
cp "${ROOT_DIR}/desktop/build/icons/appicon.png" "${DEB_ROOT}/usr/share/icons/hicolor/512x512/apps/${PKG_NAME}.png"

cat > "${DEB_ROOT}/usr/share/applications/${PKG_NAME}.desktop" <<EOF
[Desktop Entry]
Name=${APP_NAME}
Comment=Lightweight Multi-Mailbox Real-Time Inbox & Privacy OTP Client
Exec=/usr/bin/${BIN_NAME}
Icon=${PKG_NAME}
Terminal=false
Type=Application
Categories=Network;Email;
StartupWMClass=${WM_CLASS}
EOF

cat > "${DEB_ROOT}/DEBIAN/control" <<EOF
Package: ${PKG_NAME}
Version: ${VER_NUM}
Section: mail
Priority: optional
Architecture: ${ARCH}
Depends: libgtk-3-0, libwebkit2gtk-4.1-0 | libwebkit2gtk-4.0-37
Maintainer: MailLite Maintainers
Description: ${APP_NAME} - Lightweight privacy-first multi-mailbox desktop client
EOF

DEB_OUT="${OUT_DIR}/${PREFIX}-${VERSION}-linux-${ARCH}.deb"
dpkg-deb --build --root-owner-group "${DEB_ROOT}" "${DEB_OUT}"
rm -rf "${DEB_ROOT}"
echo "==> Built Linux DEB: ${DEB_OUT}"

# 2. 打包便携 tar.gz
PORTABLE_TAR="${OUT_DIR}/${PREFIX}-${VERSION}-linux-${ARCH}-portable.tar.gz"
STAGING="${OUT_DIR}/.linux-portable-${EDITION}"
rm -rf "${STAGING}"
mkdir -p "${STAGING}"
cp "${OUT_DIR}/${BIN_NAME}" "${STAGING}/${BIN_NAME}"
echo "Portable mode enabled" > "${STAGING}/maillite.portable"
tar -czf "${PORTABLE_TAR}" -C "${STAGING}" .
rm -rf "${STAGING}"
echo "==> Built Linux Portable Tarball: ${PORTABLE_TAR}"
