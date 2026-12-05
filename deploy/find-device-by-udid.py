#!/usr/bin/env python3
"""
按配对记录找出设备在哪台 IP 上 —— 并发探测。

为什么不能靠 MAC：iOS 用**私有 Wi-Fi 地址**（随机化），配对记录里存的是
出厂时的真实 MAC（Apple OUI），而网络上的 ARP 条目是随机地址 —— 两者对不上。

所以身份锚点只能是**配对记录本身**：
只向设备提供这一份记录，设备接受它就说明「这台机器就是它」。
并发探测把「逐台试」的串行等待压成一次往返。
"""
import asyncio
import json
import sys

from pymobiledevice3.lockdown import create_using_mobdev2


async def probe_one(host: str, udid: str | None):
    """试着用这一份配对记录连上去。接受 → 是这台设备。"""
    kwargs = {'hostname': host}
    if udid:
        kwargs['udid'] = udid
    try:
        lockdown = await create_using_mobdev2(**kwargs)
    except Exception:
        return None
    try:
        values = getattr(lockdown, 'all_values', None)
        if not isinstance(values, dict):
            values = {}
        return {
            'ip': host,
            'name': values.get('DeviceName'),
            'iosVersion': values.get('ProductVersion'),
            'udid': values.get('UniqueDeviceID'),
            'model': values.get('ProductType'),
            'productType': values.get('ProductType'),
        }
    except Exception:
        return None
    finally:
        try:
            await lockdown.close()
        except Exception:
            pass


async def main() -> int:
    hosts = [h for h in sys.argv[1:] if h]
    udid = None
    if hosts and hosts[0].startswith('udid='):
        udid = hosts.pop(0)[len('udid='):]
    if not hosts:
        print(json.dumps({'ok': False, 'error': 'no candidates'}))
        return 0

    # 并发探测：4~8 台设备一次性试完，而不是一台一台等
    results = await asyncio.gather(*[probe_one(h, udid) for h in hosts])
    matched = [r for r in results if r]

    out = {'ok': bool(matched), 'matches': matched, 'probed': len(hosts)}
    if matched:
        # 多个都接受时，以设备自报的 UDID 精确匹配优先
        exact = [m for m in matched if udid and m.get('udid') == udid]
        out['device'] = (exact or matched)[0]
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(asyncio.run(main()))
