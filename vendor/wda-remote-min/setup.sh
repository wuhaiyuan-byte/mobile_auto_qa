#!/usr/bin/env bash
# 一键安装: pymobiledevice3 + 配对记录 + 校验。
#
#   bash setup.sh [设备IP]
#
# 会在 ~/.local/share/pymobiledevice3/ 和 /root/.local/share/pymobiledevice3/
# 各放一份 lockdown 配对记录（tunneld / monitor 以 root 跑，要读 root 那份）。
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${1:-}"
VENV="${WDA_VENV:-$HOME/.venv-pymobiledevice3}"
PY="$VENV/bin/python"
PMD="$VENV/bin/pymobiledevice3"
UDID=$(basename "$HERE"/pair-record/*.plist .plist)

echo "=========================================================="
echo " 1/5  安装 pymobiledevice3"
echo "=========================================================="
if [ ! -x "$PMD" ]; then
  if ! command -v python3 >/dev/null 2>&1; then
    echo "!! 没有 python3"; exit 1
  fi
  PYVER=$(python3 -c 'import sys;print("%d.%d"%sys.version_info[:2])')
  echo "    系统 python: $PYVER"
  case "$PYVER" in
    3.1[0-3]|3.[2-9]|3.1[0-9]) echo "    ✅ 版本可用";;
    *) echo "    ⚠️  $PYVER 偏老/偏新。pymobiledevice3 建议 Python 3.10-3.13";
       echo "       (3.14 缺 lzfse wheel 会源码编译；3.9 会触发依赖回溯)";
       echo "       可用 brew install python@3.12 或 apt install python3-venv 后换解释器";;
  esac
  echo "    建 venv: $VENV"
  python3 -m venv "$VENV" 2>/dev/null || { echo "!! venv 创建失败（可能缺 python3-venv）"; exit 1; }
  # 优先用国内镜像 + 只用预编译 wheel，避免源码编译和依赖回溯
  PIP_ARGS=""
  if curl -s -m 5 -o /dev/null https://pypi.tuna.tsinghua.edu.cn/simple/; then
    PIP_ARGS="-i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn"
    echo "    pip 源: 清华镜像"
  fi
  "$PY" -m pip install -q --upgrade pip $PIP_ARGS || true
  "$PY" -m pip install -q $PIP_ARGS --only-binary=:all: pymobiledevice3 \
    || "$PY" -m pip install -q $PIP_ARGS pymobiledevice3 \
    || { echo "!! pymobiledevice3 安装失败"; exit 1; }
fi
echo "    ✅ $($PMD version 2>/dev/null | tail -1)"

echo
echo "=========================================================="
echo " 2/5  安装配对记录"
echo "=========================================================="
for d in "$HOME/.local/share/pymobiledevice3" "$HOME/.pymobiledevice3"; do
  mkdir -p "$d"; cp "$HERE"/pair-record/*.plist "$d"/ && echo "    ✅ $d"
done
if [ "$(id -u)" = "0" ]; then
  for d in /root/.local/share/pymobiledevice3 /root/.pymobiledevice3; do
    mkdir -p "$d"; cp "$HERE"/pair-record/*.plist "$d"/ && echo "    ✅ $d"
  done
elif [ "${WDA_SKIP_ROOT:-0}" != "1" ] && command -v sudo >/dev/null 2>&1; then
  # tunneld / monitor 以 root 跑，要能读到 root 家目录里的配对记录
  echo "    → 用 sudo 补上 /root 下的两份"
  sudo -n cp "$HERE"/pair-record/*.plist /root/.local/share/pymobiledevice3/ 2>/dev/null \
    || sudo cp "$HERE"/pair-record/*.plist /root/.local/share/pymobiledevice3/
  sudo mkdir -p /root/.local/share/pymobiledevice3 /root/.pymobiledevice3
  sudo cp "$HERE"/pair-record/*.plist /root/.local/share/pymobiledevice3/
  sudo cp "$HERE"/pair-record/*.plist /root/.pymobiledevice3/
  echo "    ✅ /root/.local/share/pymobiledevice3, /root/.pymobiledevice3"
fi

echo
echo "=========================================================="
echo " 3/5  临时端口范围（避开设备的 49xxx 服务端口）"
echo "=========================================================="
CUR=$(cat /proc/sys/net/ipv4/ip_local_port_range 2>/dev/null | tr '\t' '-')
echo "    当前: ${CUR:-未知}"
if [ -n "${CUR:-}" ]; then
  LOW=${CUR%-*}; HIGH=${CUR#*-}
  if [ "$LOW" -lt 49152 ] && [ "$HIGH" -ge 49152 ]; then
    echo "    ⚠️  设备服务端口(49xxx/65xxx)落在临时端口范围内 -> SSH 转发会随机失败"
    echo "    建议: sudo sysctl -w net.ipv4.ip_local_port_range=\"15000 48000\""
  else
    echo "    ✅ 范围已避开设备端口"
  fi
fi

echo
echo "=========================================================="
echo " 4/5  检查 iPhone 的 WDA 与开发者模式"
echo "=========================================================="
if [ -n "$HOST" ]; then
  echo "    设备: $HOST"
  "$PMD" lockdown info --mobdev2-host "$HOST" 2>/dev/null \
    | grep -E "DeviceName|ProductVersion" | sed 's/^/      /' \
    || echo "      连不上（先确认设备开了 EnableWifiConnections，且和本机同一 Wi-Fi）"
else
  echo "    （跳过，未指定设备 IP）"
fi

echo
echo "=========================================================="
echo " 5/5  完成"
echo "=========================================================="
cat <<EOF

用法（无线模式，iPhone 不需要插 USB）:

  sudo bash wifi.sh              # 建隧道 + 起 WDA
  ./wda-http.py status           # WDA 状态
  ./wda-http.py screenshot a.png # 截图
  ./wda-http.py elements         # UI 树 XML
  ./wda-http.py tap 200 400      # 点击
  ./wda-http.py type "hello"     # 输入
  ./wda-http.py press home       # 硬件键

用法（USB 模式，需要 Mac 上跑 go.sh）:

  USBMUXD_SOCKET_ADDRESS=127.0.0.1:16310 ./wda-run.py

EOF
