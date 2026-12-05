#!/usr/bin/env bash
# 在局域网里发现 iPhone 的 IP（mDNS/bonjour）。
#
# 用法:
#   bash find-device.sh              # 列出所有 Apple 设备
#   bash find-device.sh <UDID>       # 找出指定 UDID 的 IP
set -uo pipefail

UDID="${1:-}"

if ! command -v avahi-browse >/dev/null 2>&1; then
  echo "!! 没有 avahi-browse，装一下: sudo apt install avahi-utils   (macOS 自带)"
  exit 1
fi

echo "扫描局域网里的 Apple 设备 (_remotepairing._tcp / _apple-mobdev2._tcp) ..."
OUT=$(timeout 15 avahi-browse -rtp _remotepairing._tcp 2>/dev/null | grep "^=" | grep IPv4)
[ -z "$OUT" ] && OUT=$(timeout 15 avahi-browse -rtp _apple-mobdev2._tcp 2>/dev/null | grep "^=" | grep IPv4)

if [ -z "$OUT" ]; then
  echo "没扫到。检查: 设备与本机同一 Wi-Fi / 未开启 AP 隔离 / mDNS 被防火墙拦"
  exit 1
fi

if [ -n "$UDID" ]; then
  # 实例名里带 UDID 或设备名；这里按行找含 UDID 的，否则全列
  echo "$OUT" | grep -i "$UDID" || { echo "没找到含 $UDID 的条目，下面是全部:"; echo "$OUT"; }
else
  echo "$OUT" | awk -F';' '{print "  IP=" $8 "  name=" $4 "  port=" $9}'
fi

echo
echo "提示: 建议在路由器上给设备绑定静态 IP，避免地址变化导致隧道断连。"
