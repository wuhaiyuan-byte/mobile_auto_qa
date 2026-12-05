# WDA 远程驱动（精简版 · 纯无线）

在 Linux / macOS 上通过 **Wi-Fi** 远程驱动 iPhone 上的 WebDriverAgent。
**iPhone 不需要插 USB。**

## 安装

```bash
tar -xzf wda-remote-min.tar.gz && cd wda-remote-min
bash setup.sh <设备IP>        # 装依赖 + 配对记录 + 校验
```

设备 IP 不确定就 `bash find-device.sh`（走 mDNS 广播查）。

## 使用

```bash
sudo bash wifi.sh              # 建隧道 + 起 WDA，保持运行
```

另开终端：

```bash
./wda-http.py status            # WDA 状态
./wda-http.py screenshot a.png  # 截图
./wda-http.py elements          # UI 树 XML
./wda-http.py tap 200 400       # 点击
./wda-http.py type "hello"      # 输入
./wda-http.py press home        # home / volumeUp / lock
./wda-http.py window-size       # 屏幕尺寸
./wda-http.py session <bundle>  # 建 session（要 AX 快照必须带 bundle，如 com.apple.Preferences）
```

`wda-http.py` 会自动从 `ip -6 addr show` 推算隧道内设备地址，隧道重建也不用管。

## 原理（为什么必须建隧道）

```
本机 ──Wi-Fi──> iPhone:62078 (lockdown over Wi-Fi)
  └─> CoreDeviceProxy ──> 内核 TUN (设备侧 fdXX::1)
       └─> WDA HTTP API (设备内 8100)
```

WDA 在这个 iOS 18 + WDA 16.15.3 上**只绑设备回环**，Wi-Fi 直连 8100 会被丢 SYN。
CoreDevice 隧道是唯一能到达设备回环的通路。

## 前置条件（设备侧，做一次）

| 条件 | 怎么做 |
|---|---|
| 开发者模式 | 设置 → 隐私与安全性 → 开发者模式（重启生效） |
| DDI 已挂载 | 用 Xcode 连一次设备，或 `pymobiledevice3 mounter auto-mount` |
| WDA 已安装 | Xcode `Product > Test`，或 `pymobiledevice3 apps install` |
| Wi-Fi 连接已开启 | `pymobiledevice3 lockdown wifi-connections on --mobdev2-host <IP>` |

## 文档

| 文件 | 内容 |
|---|---|
| `SOP.md` | **完整 SOP（0→1）**，含「给执行者的一页纸」6 步清单 |
| `RESIGN-SOP.md` | **重签 SOP**（每 7 天一次，照着做不踩坑） |

## 文件

| 文件 | 作用 |
|---|---|
| `setup.sh` | 装 pymobiledevice3（清华源 + 只用 wheel）、放配对记录、检查端口范围、试连设备 |
| `wifi.sh` | 建隧道 + 起 WDA，串联全流程 |
| `tun-wda.py` → `tun-wifi.py` | 经 Wi-Fi lockdown 建 CoreDevice 隧道（固定 IP，不依赖 bonjour） |
| `wda-http.py` | WDA HTTP 客户端（status/screenshot/tap/type/press/elements/session） |
| `resign-wda.py` | **重签一站式**：改 bundle id + 删内嵌 XC framework + 签名 + 校验 |
| `dump-pair-record.py` | 从 usbmuxd 提取配对记录（Mac 上用，纯标准库） |
| `find-device.sh` | mDNS 查设备 IP |
| `pair-record/*.plist` | 设备的 lockdown 配对凭证 |

**配对记录跟机器无关**——它绑定的是设备不是某台电脑，复制到任何主机都能用。
但它等同于「这台电脑被 iPhone 信任过」，**别放公开仓库**。

## 需要 root 的原因

只有一处：建内核 TUN（`tun-wifi.py` 里）。其余全部普通用户权限。

## 常见问题

| 现象 | 解法 |
|---|---|
| `No device is answering at <IP>` | 设备没开 `EnableWifiConnections`；或不同网段 |
| 隧道报 `failed to start CoreDeviceProxy` | 设备锁屏了，解锁重试 |
| 隧道好了但 WDA 没起 | 确认设备上 WDA 已安装 + DDI 已挂载 |
| `GET /source` 返回空 | session 必须带 bundleId（见 `session <bundle>`） |
| WDA 签名失效 | 免费 Apple ID 签的 WDA 只有 7 天，需重签 |
| SSH 转发随机失败（用 USB 方案时） | `sudo sysctl -w net.ipv4.ip_local_port_range="15000 48000"` |
