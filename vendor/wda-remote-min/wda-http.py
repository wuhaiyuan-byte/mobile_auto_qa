#!/usr/bin/env python3
"""
直连 iPhone 上 WebDriverAgent 的 HTTP 接口（不经过 lockdown / 隧道转发 / 代理）。

WDA 起来后会在设备上监听 8100；通过 CoreDevice 隧道（见 tun-wifi.py），
VM 可以直接访问隧道内设备的 8100 —— 全程无线，不需要 USB 线。

用法:
    ./wda-http.py status
    ./wda-http.py session                     # 建 session
    ./wda-http.py screenshot out.png
    ./wda-http.py tap 200 400
    ./wda-http.py type "hello"
    ./wda-http.py press home
    ./wda-http.py window-size
    ./wda-http.py elements
"""
import json
import os
import re
import socket
import subprocess
import sys

PORT = int(os.environ.get("WDA_PORT", "8100"))
SESSION = None
TUNNELD = os.environ.get("TUNNELD", "http://127.0.0.1:49151")


def discover_host():
    """WDA 所在设备的地址。优先级: 环境变量 -> tunneld API -> TUN 接口反推。"""
    env = os.environ.get("WDA_HOST")
    if env:
        return env
    # tunneld 的 HTTP API
    try:
        import urllib.request
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(TUNNELD, timeout=5) as r:
            data = json.load(r)
        for devs in data.values():
            for d in devs:
                return d["tunnel-address"]
    except Exception:
        pass
    # TUN 接口的 ::2 是本机侧，同网段的 ::1 就是设备侧
    try:
        out = subprocess.run(["ip", "-6", "addr", "show"], capture_output=True, text=True).stdout
        m = re.search(r"inet6 (fd[0-9a-f:]+)::2/\d+", out)
        if m:
            return m.group(1) + "::1"
    except Exception:
        pass
    return "127.0.0.1"


HOST = discover_host()


def call(method, path, body=None, raw=False, timeout=30):
    """裸 socket 发 HTTP/1.1。urllib 会被 WDA reset，curl 正常，所以用 socket。"""
    payload = b"" if body is None else json.dumps(body).encode()
    lines = [f"{method} {path} HTTP/1.1", "Host: localhost", "Connection: close"]
    if body is not None:
        lines.append("Content-Type: application/json")
    lines.append(f"Content-Length: {len(payload)}")
    request = ("\r\n".join(lines) + "\r\n\r\n").encode() + payload

    try:
        with socket.create_connection((HOST, PORT), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall(request)
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                buf += chunk
            head, _, rest = buf.partition(b"\r\n\r\n")
            clen = 0
            for line in head.split(b"\r\n"):
                if line.lower().startswith(b"content-length:"):
                    try:
                        clen = int(line.split(b":")[1].strip())
                    except ValueError:
                        clen = 0
            body_bytes = rest
            while len(body_bytes) < clen:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                body_bytes += chunk
    except Exception as e:
        return {"_error": "connect failed", "_detail": f"{type(e).__name__}: {e}"}

    if not buf:
        return {"_error": "empty response"}
    if raw:
        # WDA 的 /screenshot 返回 {"value": "<base64 PNG>"}，不是裸二进制
        try:
            j = json.loads(body_bytes[:clen].decode("utf-8"))
            if isinstance(j, dict) and isinstance(j.get("value"), str):
                import base64
                return base64.b64decode(j["value"])
        except Exception:
            pass
        return body_bytes[:clen] if clen else body_bytes
    try:
        return json.loads(body_bytes[:clen].decode("utf-8"))
    except Exception:
        return {"_raw": body_bytes[:400].decode("utf-8", "replace")}


def need_session(bundle_id=None):
    """建 session。bundle_id 必须给 —— 否则 WDA 附着在 SpringBoard 上，
    AX 快照取不到（GET /source 返回 0 字节）。"""
    global SESSION
    caps = {"bundleId": bundle_id} if bundle_id else {}
    resp = call("POST", "/session", {"capabilities": {"alwaysMatch": caps, "desiredCapabilities": caps}})
    if isinstance(resp, dict):
        sid = resp.get("sessionId") or (resp.get("value") or {}).get("sessionId")
        if sid:
            SESSION = sid
            return sid
    return None


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    cmd = sys.argv[1]
    args = sys.argv[2:]

    if cmd == "status":
        print(json.dumps(call("GET", "/status"), indent=2, ensure_ascii=False))
        return 0

    if cmd == "session":
        # 可选: session <bundle-id>   (要 AX 快照就必须带)
        bundle = args[0] if args else None
        sid = need_session(bundle)
        print(f"sessionId = {sid}" if sid else "建 session 失败")
        return 0 if sid else 1

    if not need_session():
        print("无法建立 session —— WDA 还没起来？先启动 runner。", file=sys.stderr)
        return 1

    if cmd == "screenshot":
        out = args[0] if args else "wda-screenshot.png"
        png = call("GET", f"/session/{SESSION}/screenshot", raw=True)
        if isinstance(png, dict):
            print(json.dumps(png, indent=2), file=sys.stderr)
            return 1
        with open(out, "wb") as f:
            f.write(png)
        print(f"已保存 {out} ({len(png)} 字节)")
        return 0

    if cmd == "tap":
        r = call("POST", f"/session/{SESSION}/wda/tap/0", {"x": int(args[0]), "y": int(args[1])})
        print(json.dumps(r, indent=2, ensure_ascii=False))
        return 0

    if cmd == "type":
        r = call("POST", f"/session/{SESSION}/wda/keys", {"value": list(args[0])})
        print(json.dumps(r, indent=2, ensure_ascii=False))
        return 0

    if cmd == "press":
        r = call("POST", f"/session/{SESSION}/wda/pressButton", {"name": args[0]})
        print(json.dumps(r, indent=2, ensure_ascii=False))
        return 0

    if cmd == "window-size":
        r = call("GET", f"/session/{SESSION}/window/size")
        print(json.dumps(r, indent=2, ensure_ascii=False))
        return 0

    if cmd == "elements":
        r = call("GET", f"/session/{SESSION}/source")
        if isinstance(r, dict) and isinstance(r.get("value"), str):
            print(r["value"][:4000])
        else:
            print(json.dumps(r, indent=2, ensure_ascii=False))
        return 0

    print(f"未知命令: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
