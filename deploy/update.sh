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
git pull --ff-only origin main
NEW_HEAD="$(git rev-parse --short HEAD 2>/dev/null || echo 'unknown')"
echo "    版本: ${OLD_HEAD} -> ${NEW_HEAD}"

# 2. 使用隔离版 Node 22（如果存在）
if [ -x "${RUNTIME_DIR}/node22/bin/node" ]; then
  export PATH="${RUNTIME_DIR}/node22/bin:${PATH}"
fi
echo "[2/5] 当前 Node: $(node -v) | npm: $(npm -v)"

# 3. 自动升级 scrcpy-server 到 v3.1（兼容 Android 15 / 荣耀 / vivo）
mkdir -p "${RUNTIME_DIR}"
if [ ! -f "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}" ]; then
  echo "[3/5] 升级下载 scrcpy-server-v${SCRCPY_VER}..."
  curl -4 -fSL --max-time 60 "https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VER}/scrcpy-server-v${SCRCPY_VER}" -o "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}" || \
  curl -4 -fSL --max-time 60 "https://gh-proxy.com/https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VER}/scrcpy-server-v${SCRCPY_VER}" -o "${RUNTIME_DIR}/scrcpy-server-v${SCRCPY_VER}"
else
  echo "[3/5] scrcpy-server-v${SCRCPY_VER} 已就绪。"
fi

# 4. 安装增量依赖并重新构建前端
echo "[4/5] 同步依赖并构建前端..."
if [ "${OLD_HEAD}" = "unknown" ] || ! git diff --quiet "${OLD_HEAD}" "${NEW_HEAD}" -- package.json package-lock.json 2>/dev/null; then
  npm install --registry="${NPM_REGISTRY}"
fi
if [ "${OLD_HEAD}" = "unknown" ] || ! git diff --quiet "${OLD_HEAD}" "${NEW_HEAD}" -- client/package.json client/package-lock.json 2>/dev/null; then
  npm --prefix client install --registry="${NPM_REGISTRY}"
fi
npm run build

# 5. 重启服务并做健康检查
echo "[5/5] 重启服务并检查状态..."
if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files | grep -q '^autoqa\.service'; then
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
