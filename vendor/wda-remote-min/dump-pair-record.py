#!/usr/bin/env python3
"""
从 usbmuxd 读取设备的 lockdown 配对记录 —— 纯标准库，无需安装任何东西。

为什么绕开 /var/db/lockdown：
    macOS 上 /var/db/lockdown 被 SIP 保护，root 也读不了（sudo ls 报
    "Operation not permitted"）。但 usbmuxd 自己能读它，并通过
    /var/run/usbmuxd 这个 unix socket 以 ReadPairRecord 消息提供出来。
    该 socket 是 666 权限、不在 SIP 范围内，所以普通用户直接读。

用法:
    python3 dump-pair-record.py <输出目录> [UDID ...]

不带 UDID 时先列出 usbmuxd 已知的所有设备，再逐个导出记录。
"""
import os
import plistlib
import socket
import struct
import sys

USBMUXD_PIPE = "/var/run/usbmuxd"
PROTO_VERSION = 1   # UsbmuxdVersion.PLIST
MSG_PLIST = 8       # UsbmuxdMessageType.PLIST


def _recv_exact(sock, n):
    buf = b""
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError(f"usbmuxd 提前关闭，已读 {len(buf)}/{n} 字节")
        buf += chunk
    return buf


def send_plist(sock, tag, message):
    # 必须用 XML plist（plistlib 默认格式）：libimobiledevice 的 usbmuxd 收到
    # binary plist 请求时不回任何东西，表现就是读超时。pymobiledevice3 同样用 XML。
    payload = plistlib.dumps(message)
    header = struct.pack("<III", PROTO_VERSION, MSG_PLIST, tag)
    # 长度字段含自身 4 字节
    sock.sendall(struct.pack("<I", 4 + len(header) + len(payload)) + header + payload)


def recv_plist(sock):
    length = struct.unpack("<I", _recv_exact(sock, 4))[0]
    body = _recv_exact(sock, length - 4)
    version, message, tag = struct.unpack("<III", body[:12])
    if message != MSG_PLIST:
        raise RuntimeError(f"期望 PLIST 消息(type=8)，收到 type={message}")
    return plistlib.loads(body[12:])


def request(sock, tag, message):
    send_plist(sock, tag, message)
    return recv_plist(sock)


def client_fields():
    return {
        "ClientVersionString": "dump-pair-record",
        "ProgName": "dump-pair-record",
        "kLibUSBMuxVersion": 3,
    }


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    outdir = sys.argv[1]
    wanted = sys.argv[2:]

    if not os.path.exists(USBMUXD_PIPE):
        print(f"找不到 {USBMUXD_PIPE}", file=sys.stderr)
        return 1

    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(10)
    sock.connect(USBMUXD_PIPE)
    try:
        resp = request(sock, 1, {"MessageType": "ListDevices", **client_fields()})
        devices = resp.get("DeviceList") or []

        if devices:
            print(f"usbmuxd 已知设备 {len(devices)} 台:")
            for d in devices:
                props = d.get("Properties", {})
                print(f"  {props.get('SerialNumber')}  "
                      f"({props.get('ConnectionType')}, product={props.get('ProductID')})")
        else:
            print("usbmuxd 当前无在线设备（iPhone 没插 USB）。")
            print("ReadPairRecord 读的是已存的记录，设备离线也取得到。")

        serials = [d.get("Properties", {}).get("SerialNumber") for d in devices]
        if wanted:
            # 显式指定了 UDID 就用它，不依赖在线设备列表
            serials = list(wanted)
        elif not serials:
            print("请在命令行给出 UDID： python3 dump-pair-record.py <输出目录> <UDID>")
            return 1

        os.makedirs(outdir, exist_ok=True)
        rc = 0
        for i, serial in enumerate(serials):
            if not serial:
                continue
            try:
                resp = request(sock, 100 + i, {
                    "MessageType": "ReadPairRecord",
                    "PairRecordID": serial,
                    **client_fields(),
                })
            except Exception as e:
                print(f"  {serial}: 读取失败 {e}", file=sys.stderr)
                rc = 1
                continue

            data = resp.get("PairRecordData")
            if data is None:
                print(f"  {serial}: usbmuxd 里没有这台设备的配对记录")
                rc = 1
                continue
            if isinstance(data, str):
                data = data.encode()
            record = plistlib.loads(data)
            path = os.path.join(outdir, f"{serial}.plist")
            with open(path, "wb") as f:
                f.write(plistlib.dumps(record, fmt=plistlib.FMT_BINARY))
            print(f"  {serial}: 已导出 -> {path}  (字段: {sorted(record.keys())})")
        return rc
    finally:
        sock.close()


if __name__ == "__main__":
    raise SystemExit(main())
