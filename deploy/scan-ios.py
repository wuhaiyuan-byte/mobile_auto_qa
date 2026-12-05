#!/usr/bin/env python3
"""
在本地网段里扫 mobdev2 端口（62078）找出 iPhone —— 不依赖 mDNS。

iOS 的 mDNS 广播在很多网络环境里被 AP 隔离或防火墙挡掉，
但只要设备和本机三层可达，它的 62078 端口是开着的。

用法：
    python3 scan-ios.py [--cidr 192.168.3.0/24] [--timeout 0.4]
"""
import argparse
import concurrent.futures
import ipaddress
import socket
import sys

MOBILEDEV2_PORT = 62078


def probe(ip: str, timeout: float) -> bool:
    s = socket.socket()
    s.settimeout(timeout)
    try:
        s.connect((ip, MOBILEDEV2_PORT))
        return True
    except OSError:
        return False
    finally:
        s.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--cidr', default=None, help='要扫描的网段，默认自动推断')
    ap.add_argument('--timeout', type=float, default=0.4)
    args = ap.parse_args()

    if args.cidr:
        net = ipaddress.ip_network(args.cidr, strict=False)
    else:
        # 从本机路由表推断出口网段
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(('8.8.8.8', 80))
            local = s.getsockname()[0]
        except OSError:
            print('无法确定本机网段，请用 --cidr 指定', file=sys.stderr)
            return 1
        finally:
            s.close()
        net = ipaddress.ip_network(f'{local}/24', strict=False)
        print(f'# 扫描网段 {net}（本机 {local}）', file=sys.stderr)

    hosts = [str(h) for h in net.hosts()]
    found = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=64) as pool:
        futures = {pool.submit(probe, ip, args.timeout): ip for ip in hosts}
        for fut in concurrent.futures.as_completed(futures):
            if fut.result():
                found.append(futures[fut])

    found.sort(key=lambda x: ipaddress.ip_address(x))
    for ip in found:
        print(ip)
    print(f'# 找到 {len(found)} 台设备（端口 {MOBILEDEV2_PORT}）', file=sys.stderr)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
