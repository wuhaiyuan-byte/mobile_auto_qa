#!/usr/bin/env bash
set -euo pipefail

# AutoQA Studio 一键初始化部署脚本 (Ubuntu / Debian x86_64)
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME_DIR="${APP_DIR}/.runtime"
NODE_VER="v22.14.0"
SCRCPY_VER="3.1"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"

echo "=================================================="
echo "  AutoQA Studio 一键部署脚本"
echo "  项目目录: ${APP_DIR}"
echo "=================================================="

# 1. 安装基础系统工具 (ffmpeg, curl, xz-utils, unzip)
echo "[1/6] 检查并安装系统依赖 (ffmpeg, curl, xz-utils, unzip)..."
if command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update -y
  sudo apt-get install -y ffmpeg curl xz-utils unzip ca-certificates
else
  echo "⚠️ 非 apt 系统，请手动确保已安装 ffmpeg、curl、xz、unzip"
fi

# 2. 下载 Google 官方版 platform-tools (ADB，自带 OpenScreen mDNS 扫码配对，避免 Ubuntu apt 旧版缺失 mDNS)
mkdir -p "${RUNTIME_DIR}"
if [ ! -x "${RUNTIME_DIR}/platform-tools/adb" ]; then
  echo "[2/6] 下载 Google 官方版 platform-tools (ADB)..."
  curl -4 -fSL --max-time 90 "https://dl.google.com/android/repository/platform-tools-latest-linux.zip" -o "${RUNTIME_DIR}/platform-tools.zip"
  unzip -qo "${RUNTIME_DIR}/platform-tools.zip" -d "${RUNTIME_DIR}"
  rm -f "${RUNTIME_DIR}/platform-tools.zip"
else
  echo "[2/6] 检测到隔离版 Google platform-tools (ADB) 已存在，跳过下载。"
fi
export PATH="${RUNTIME_DIR}/platform-tools:${PATH}"
echo "    ADB 版本: $(adb version | head -n 1)"

# 3. 下载项目隔离版 Node 22 LTS (不影响宿主机原有 Node 环境)
if [ ! -x "${RUNTIME_DIR}/node22/bin/node" ]; then
  echo "[3/6] 下载并安装隔离版 Node ${NODE_VER}..."
  curl -4 -fSL --max-time 120 "https://npmmirror.com/mirrors/node/${NODE_VER}/node-${NODE_VER}-linux-x64.tar.xz" -o "${RUNTIME_DIR}/node22.tar.xz"
  tar -xf "${RUNTIME_DIR}/node22.tar.xz" -C "${RUNTIME_DIR}"
  rm -f "${RUNTIME_DIR}/node22.tar.xz"
  mv "${RUNTIME_DIR}/node-${NODE_VER}-linux-x64" "${RUNTIME_DIR}/node22"
else
  echo "[3/6] 检测到隔离版 Node 22 已存在，跳过下载。"
fi

export PATH="${RUNTIME_DIR}/node22/bin:${PATH}"
echo "    Node 版本: $(node -v) | npm 版本: $(npm -v)"

# 4. 下载 scrcpy-server v3.1 (用于低延迟 H.264 / MJPEG 投屏)
if [ ! -f "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}" ]; then
  echo "[4/6] 下载 scrcpy-server-v${SCRCPY_VER}..."
  curl -4 -fSL --max-time 60 "https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VER}/scrcpy-server-v${SCRCPY_VER}" -o "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}" || \
  curl -4 -fSL --max-time 60 "https://gh-proxy.com/https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VER}/scrcpy-server-v${SCRCPY_VER}" -o "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}"
else
  echo "[4/6] 检测到 scrcpy-server-v${SCRCPY_VER} 已存在，跳过下载。"
fi

# 5. 安装官方 @midscene/cli 与 @midscene/android (跳过 Chromium 下载)
echo "[5/6] 安装官方 @midscene/cli 与 @midscene/android..."
mkdir -p "${RUNTIME_DIR}/midscene"
cd "${RUNTIME_DIR}/midscene"
if [ ! -f package.json ]; then
  npm init -y >/dev/null
fi
PUPPETEER_SKIP_DOWNLOAD=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
  npm install --registry="${NPM_REGISTRY}" @midscene/cli @midscene/android @midscene/ios
echo "    Midscene CLI 版本: $(./node_modules/.bin/midscene --version)"

# 6. 安装前后端依赖并构建前端
echo "[6/6] 安装 AutoQA Studio 依赖并构建前端..."
cd "${APP_DIR}"
npm install --registry="${NPM_REGISTRY}"
npm --prefix client install --registry="${NPM_REGISTRY}"
npm run build

echo ""
echo "✅ 部署准备全部完成！"
echo "--------------------------------------------------"
echo "  手动启动测试: cd ${APP_DIR} && ${RUNTIME_DIR}/node22/bin/node server/index.js"
echo "  配置开机自启: 参考 ${APP_DIR}/DEPLOY.md 中的 systemd 步骤"
echo "  默认访问地址: http://<本机局域网IP>:3080"
echo "--------------------------------------------------"
