#!/usr/bin/env bash
# 无线模式一条命令搞定:
#   1. 经 Wi-Fi lockdown 建 CoreDevice 隧道 (内核 TUN, 需要 root)
#   2. 通过隧道用 CoreDevice 的 process control 起 WDA runner
#   3. 之后 ./wda-http.py 就能直连隧道内的 WDA
#
# 前提:
#   - iPhone 与本机同一 Wi-Fi, 且已开启 EnableWifiConnections
#     (用 pymobiledevice3 lockdown wifi-connections on 打开)
#   - 本机已有该设备的 lockdown 配对记录:
#     ~/.local/share/pymobiledevice3/<UDID>.plist 和 /root/.local/share/pymobiledevice3/<UDID>.plist
#   - iPhone 不需要插 USB
#
# 用法: sudo bash wifi.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 解释器路径：可用 WDA_PYTHON / WDA_PMD 覆盖（平台会自动填入本机探测到的路径），
# 默认沿用本机原方案的路径。
PY="${WDA_PYTHON:-/home/opencode/.venvs/pymobiledevice3/bin/python}"
PMD="${WDA_PMD:-/home/opencode/.venvs/pymobiledevice3/bin/pymobiledevice3}"
HOST="${WDA_DEVICE_HOST:-192.168.1.101}"
BUNDLE="${WDA_XCTRUNNER:-com.wuhy.wda.runner.xctrunner}"

cleanup() { kill $TUN_PID 2>/dev/null; }
trap cleanup EXIT INT TERM

echo "==> [1/3] 经 Wi-Fi 建 CoreDevice 隧道 (设备 $HOST)"
# 隧道日志路径：默认保持原样，但允许外部指定。
# ⚠ 必须是**每条隧道各自一份** —— 两台设备同时建隧道时写同一个文件会互相覆盖，
#   双方都读到对方的地址，于是「一台通一台不通」（画面随机黑屏）。
TUN_LOG="${WDA_TUN_LOG:-/tmp/tun-wifi.log}"
sudo -E "$PY" "$HERE/tun-wifi.py" "$HOST" > "$TUN_LOG" 2>&1 &
TUN_PID=$!

for i in $(seq 1 30); do
  # tun-wifi.py 打印的是「隧道就绪: <IPv6地址>:<RSD端口>」，
  # 这里要拆成地址和端口两段。
  # 注意 awk 取的是 $2 不是 $3 —— 「隧道就绪: <地址>」按空格分隔只有 2 个字段，
  # 原写法 $3 恒为空，是一处 off-by-one。
  TUN_LINE=$(grep -oE "隧道就绪: [0-9a-f:]+" "$TUN_LOG" 2>/dev/null | tail -1 | awk '{print $2}')
  ADDR="${TUN_LINE%:*}"
  RSD_PORT="${TUN_LINE##*:}"
  if [ -n "${ADDR:-}" ] && [ -n "${RSD_PORT:-}" ]; then break; fi
  ADDR=""; RSD_PORT=""
  sleep 2
done
if [ -z "${ADDR:-}" ]; then
  echo "!! 隧道没建起来:"; cat "$TUN_LOG"; exit 1
fi
echo "    隧道内设备地址: $ADDR (RSD 端口 $RSD_PORT)"

echo "==> [2/3] 通过隧道起 WDA runner: $BUNDLE"
"$PMD" developer dvt launch "$BUNDLE" --rsd "$ADDR" "$RSD_PORT" 2>&1 | grep -viE "urllib3|warnings.warn|Trying again" | tail -3

echo "==> [3/3] 等待 WDA HTTP 服务"
for i in $(seq 1 20); do
  if curl -s -m 3 --noproxy '*' "http://[$ADDR]:8100/status" 2>/dev/null | grep -q '"ready"'; then
    echo "    ✅ WDA 就绪"
    break
  fi
  sleep 3
done

cat <<EOF

------------------------------------------------------------
WDA 地址 : http://[$ADDR]:8100

  cd $HERE
  ./wda-http.py status
  ./wda-http.py screenshot /tmp/s.png
  ./wda-http.py elements
  ./wda-http.py tap 200 400
  ./wda-http.py type "hello"
  ./wda-http.py press home

本脚本保持运行，Ctrl+C 结束。
------------------------------------------------------------
EOF

wait $TUN_PID
