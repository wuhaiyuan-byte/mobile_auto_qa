#!/usr/bin/env python3
"""
纯无线：经 Wi-Fi lockdown (mobdev2) 建立 CoreDevice 隧道，建内核可路由 TUN。

这是 tunneld 的 mobdev2 monitor 的固定 IP 版本 —— 不依赖 bonjour 发现
(iOS 在有 CoreDevice 隧道时不会广播 _apple-mobdev2._tcp，所以 bonjour 找不到)。

链路:
    VM --Wi-Fi--> iPhone:62078 (lockdown over Wi-Fi)
      -> com.apple.internal.devicecompute.CoreDeviceProxy
      -> 内核 TUN (设备侧 fdXX::1, VM 侧 fdXX::2)
    之后 VM 可直连隧道内设备的任意端口 (含 WDA 的 8100)

需要 root (建 TUN)。用法:
    sudo ./tun-wifi.py [设备IP]
"""
import asyncio
import os
import sys

from pymobiledevice3.lockdown import create_using_mobdev2
from pymobiledevice3.remote.common import TunnelProtocol
from pymobiledevice3.remote.module_imports import start_tunnel
from pymobiledevice3.remote.tunnel_service import CoreDeviceTunnelProxy

HOST = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("WDA_DEVICE_HOST", "192.168.1.101")


async def main():
    print(f"[1/3] Wi-Fi lockdown -> {HOST}:62078 ...", flush=True)
    lockdown = await create_using_mobdev2(HOST)
    try:
        name = lockdown.get_value("DeviceName")
    except Exception:
        name = "?"
    print(f"      已连接: {name} / iOS {lockdown.product_version} / {lockdown.udid}", flush=True)

    print("[2/3] CoreDeviceProxy ...", flush=True)
    proxy = await CoreDeviceTunnelProxy.create(lockdown)
    print(f"      服务已开 (device {proxy.remote_identifier})", flush=True)

    print("[3/3] 建立内核 TUN ...", flush=True)
    async with start_tunnel(proxy, protocol=TunnelProtocol.TCP) as tun:
        print(f"      ✅ 隧道就绪: {tun.address}:{tun.port}", flush=True)
        print(f"      设备在隧道内: [{tun.address}]:8100  (WDA)", flush=True)
        print("\n保持运行。Ctrl+C 结束。", flush=True)
        await tun.client.wait_closed()


if __name__ == "__main__":
    try:
        raise SystemExit(asyncio.run(main()))
    except KeyboardInterrupt:
        print("\nbye")
