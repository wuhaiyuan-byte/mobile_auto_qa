#!/usr/bin/env bash
set -euo pipefail

# AutoQA Studio 一键平滑更新脚本 (保留 data/store.json 配置与测试记录)
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME_DIR="${APP_DIR}/.runtime"
SCRCPY_VER="3.1"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"

echo "=================================================="
echo "  AutoQA Studio 一键更新"
echo "  项目目录: ${APP_DIR}"
echo "=================================================="

cd "${APP_DIR}"

# 1. 拉取最新代码
echo "[1/5] 拉取最新代码 (origin/main)..."
OLD_HEAD="$(git rev-parse --short HEAD 2>/dev/null || echo 'unknown')"
git -c http.version=HTTP/1.1 pull --ff-only origin main
NEW_HEAD="$(git rev-parse --short HEAD 2>/dev/null || echo 'unknown')"
echo "    版本: ${OLD_HEAD} -> ${NEW_HEAD}"

# 2. 使用隔离版 Node 22（如果存在）
if [ -x "${RUNTIME_DIR}/node22/bin/node" ]; then
  export PATH="${RUNTIME_DIR}/node22/bin:${PATH}"
fi
echo "[2/5] 当前 Node: $(node -v) | npm: $(npm -v)"

# 3. 校验并对齐隔离运行时依赖（scrcpy-server v3.1 + Google 官方 platform-tools + ffmpeg）
mkdir -p "${RUNTIME_DIR}"
if [ ! -f "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}" ]; then
  echo "[3/5] 升级下载 scrcpy-server-v${SCRCPY_VER}..."
  curl -4 -fSL --max-time 60 "https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VER}/scrcpy-server-v${SCRCPY_VER}" -o "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}" || \
  curl -4 -fSL --max-time 60 "https://gh-proxy.com/https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VER}/scrcpy-server-v${SCRCPY_VER}" -o "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}"
else
  echo "[3/5] scrcpy-server-v${SCRCPY_VER} 已就绪。"
fi

# 强制安装 Google 官方版 platform-tools 到 .runtime（避免 Ubuntu/Debian apt 版 adb 裁掉 OpenScreen mDNS）
if [ ! -x "${RUNTIME_DIR}/platform-tools/adb" ]; then
  echo "    正在安装 Google 官方版 platform-tools (含 OpenScreen mDNS 扫码配对)..."
  if ! command -v unzip >/dev/null 2>&1; then
    sudo apt-get install -y unzip >/dev/null 2>&1 || true
  fi
  curl -4 -fSL --max-time 90 "https://dl.google.com/android/repository/platform-tools-latest-linux.zip" -o "${RUNTIME_DIR}/platform-tools.zip" && \
  unzip -qo "${RUNTIME_DIR}/platform-tools.zip" -d "${RUNTIME_DIR}" && \
  rm -f "${RUNTIME_DIR}/platform-tools.zip"
fi

if [ -x "${RUNTIME_DIR}/platform-tools/adb" ]; then
  # 停掉可能残留的旧版系统 adb daemon，确保切到官方版 daemon
  adb kill-server >/dev/null 2>&1 || true
  MDNS_INFO="$("${RUNTIME_DIR}/platform-tools/adb" mdns check 2>&1 || true)"
  echo "    官方 ADB: $("${RUNTIME_DIR}/platform-tools/adb" version | head -n 1) | mDNS: ${MDNS_INFO:-unavailable}"
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "⚠️ 未检测到 ffmpeg，尝试自动安装..."
  sudo apt-get install -y ffmpeg >/dev/null 2>&1 || true
fi

# 确保隔离版 Midscene 已安装 @midscene/ios（支持 iOS WDA）
if [ -d "${RUNTIME_DIR}/midscene" ] && [ ! -d "${RUNTIME_DIR}/midscene/node_modules/@midscene/ios" ]; then
  echo "    正在为 Midscene 补充安装 @midscene/ios..."
  (cd "${RUNTIME_DIR}/midscene" && PUPPETEER_SKIP_DOWNLOAD=true PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --no-audit --no-fund --registry="${NPM_REGISTRY}" @midscene/ios) || true
fi

# 4. 同步依赖并重新构建前端（始终校验依赖完整性，避免手动 git pull 后漏装新包）
echo "[4/5] 同步依赖并构建前端..."
npm install --no-audit --no-fund --registry="${NPM_REGISTRY}"
npm --prefix client install --no-audit --no-fund --registry="${NPM_REGISTRY}"
npm run build

# 4.5 重新打补丁：开启 Midscene 内置的 scrcpy 截图通道。
#     @midscene/android 升级后补丁会失效，这里每次更新都自动重新应用。
#     不打这个补丁的话，Midscene 每张截图都走 adb exec-out screencap
#     （Wi-Fi ADB 实测 1.4s/帧、2.7MB/帧），测试会非常慢。
echo "[4.5/5] 应用 Midscene scrcpy 截图通道补丁..."
if [ -f "${APP_DIR}/deploy/patch-midscene-scrcpy.js" ]; then
  node "${APP_DIR}/deploy/patch-midscene-scrcpy.js" || echo "⚠️ scrcpy 补丁未应用成功（不影响运行，但取屏会变慢）"
fi

# 5. 重启服务并做健康检查
echo "[5/5] 重启服务并检查状态..."
if command -v systemctl >/dev/null 2>&1 && [ -f /etc/systemd/system/autoqa.service ]; then
  sudo systemctl restart autoqa
  sleep 2
  if curl -fsS http://127.0.0.1:3080/api/system/status >/dev/null 2>&1; then
    echo "✅ 更新完成！autoqa 服务已重启并健康运行 (${NEW_HEAD})"
  else
    echo "⚠️ 服务已重启，但 3080 端口暂未响应，请查看日志: sudo journalctl -u autoqa -n 30"
  fi
else
  echo "✅ 代码与前端已更新至 ${NEW_HEAD}！"
  echo "   未检测到 systemd 的 autoqa 服务，请手动重启进程。"
fi
