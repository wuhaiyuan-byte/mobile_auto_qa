# iPhone 无线远程调试 WDA · 完整 SOP（0 → 1）

---

# ⚡ 给执行者的一页纸

> 你不需要知道任何原理，按顺序做就行。全程约 30 分钟。

## 步骤 1 · iPhone 上开开发者模式

设置 → 隐私与安全性 → 开发者模式 → 打开 → **按提示重启手机**

设置 → 显示与亮度 → 自动锁定 → **永不**（锁屏会导致隧道建不起来）

## 步骤 2 · 拿到 iPhone 的 UDID

在 **Mac** 上执行：

```bash
xcrun devicectl list devices
```

抄下 `Identifier` 那一串，形如 `00008020-001C181811A3002E`，下面到处要用。

> 没有 Mac？在 Linux 上插线后 `pymobiledevice3 usbmux list` 也能看到 UDID。

## 步骤 3 · 拿到「配对记录」（最关键，见下方详述）

**这步是整个方案的地基**：Linux 主机必须有「被这台 iPhone 信任过」的凭证，否则连不上。

二选一：

| 路径 | 做法 | 需要 Mac？ |
|---|---|---|
| **A（推荐）** | iPhone 插到 **Linux 主机**，跑 `pymobiledevice3 lockdown pair`，手机上点「信任此电脑」 | ❌ 不需要 |
| **B** | 从已信任的 Mac 导出（`dump-pair-record.py`，纯标准库脚本） | ✅ 需要 |

详细步骤见 **阶段 3**。

## 步骤 4 · 装到 Linux 主机

```bash
tar -xzf wda-remote-min.tar.gz && cd wda-remote-min
bash setup.sh <设备IP>          # 设备IP 用 bash find-device.sh 查
```

## 步骤 5 · 打开设备的「Wi-Fi 连接」（一次性）

```bash
pymobiledevice3 lockdown wifi-connections on --mobdev2-host <设备IP>
```

## 步骤 6 · 启动并验收

```bash
sudo bash wifi.sh
```

另开一个终端：

```bash
./wda-http.py status            # 期望 "ready": true
./wda-http.py screenshot proof.png   # 拍张照，手机屏幕上是什么就是什么
```

**成了。** 之后 iPhone 不用插线。

---

# 阶段 3 详解 · 配对记录怎么拿

## 为什么必须要它

iOS 的 lockdown 服务要求客户端出示**加密配对凭证**（pairing record）。没有它，设备直接拒绝所有连接——包括 Wi-Fi 隧道。

## 路径 A · Linux 主机自己配对（不需要 Mac）

**这一步只需要插一次 USB，之后永久无线。**

```bash
# 1. iPhone 用数据线插到 Linux 主机，解锁屏幕
# 2. Linux 上执行
pymobiledevice3 lockdown pair
```

手机会弹出 **「信任此电脑」** → 点「信任」→ 输入锁屏密码。

```
请在设备上点击信任此电脑，然后按 Enter 继续...
Pairing completed, pair record saved to /root/.local/share/pymobiledevice3/00008020-001C181811A3002E.plist
```

**这条命令需要 root**（usbmuxd 记录目录属 root）。如果用普通用户跑：

```bash
sudo pymobiledevice3 lockdown pair
```

> ⚠️ sudo 会让程序去 `/root/` 找记录。如果你想让普通用户也能用，把记录复制一份：
> ```bash
> sudo cp /root/.local/share/pymobiledevice3/<UDID>.plist ~/.local/share/pymobiledevice3/
> ```
> `setup.sh` 会自动做这件事（它检测到 root 权限时会主动同步）。

## 路径 B · 从已信任的 Mac 迁移

**为什么要走 usbmuxd 而不是直接拷文件**：

```bash
sudo ls /var/db/lockdown/
# ls: /var/db/lockdown/: Operation not permitted
```

`/var/db` 被 **SIP（系统完整性保护）** 拦着，**root 也读不了**。

但 usbmuxd 自己能读它，并通过 `/var/run/usbmuxd`（unix socket，666 权限，不在 SIP 范围内）提供出来。

用包里的纯标准库脚本（**不需要装任何东西**，Mac 自带 python3 即可）：

```bash
# 在 Mac 上，脚本在 wda-remote-min/ 目录下
python3 dump-pair-record.py ~/Desktop/lockdown-records <UDID>
```

输出：

```
usbmuxd 已知设备 1 台:
  id=2  00008020-001C181811A3002E  (USB)
  00008020-001C181811A3002E: 已导出 -> /Users/chimaoshu/Desktop/lockdown-records/00008020-001C181811A3002E.plist  (字段: ['DeviceCertificate', 'EscrowBag', 'HostCertificate', 'HostID', 'HostPrivateKey', 'RootCertificate', 'RootPrivateKey', 'SystemBUID', 'WiFiMACAddress'])
```

然后：

```bash
scp ~/Desktop/lockdown-records/<UDID>.plist user@linux_host:~/
# Linux 主机上
mkdir -p ~/.local/share/pymobiledevice3
cp ~/<UDID>.plist ~/.local/share/pymobiledevice3/
sudo cp ~/<UDID>.plist /root/.local/share/pymobiledevice3/
```

## 两种路径的产物一样

```
<UDID>.plist    ~6.7KB
```

**它绑定的是「设备」，不是「某台电脑」** —— 拷到任何主机都能用。实测：Mac 上导出的一份，在 Linux 主机上直接用 Wi-Fi 连上了这台 iPhone。

> ⚠️ 它等同于「这台电脑被 iPhone 信任过」的凭证。**别放公开仓库、别贴群里。**

## 常见问题

| 现象 | 原因 | 解法 |
|---|---|---|
| `Operation not permitted` | 直接读 `/var/db/lockdown`（SIP） | 走 usbmuxd（路径 B 的脚本） |
| `usbmuxd 里没有这台设备的配对记录` | 这台 Mac 从没信任过这台 iPhone | 在 Mac 上先 `pymobiledevice3 lockdown pair` |
| `usbmuxd 当前无在线设备` | 设备没插 USB | **没关系**，记录是已存的，离线也能取（脚本显式给 UDID 时不依赖在线列表） |
| Linux 上 `lockdown pair` 报 `Connection refused` | usbmuxd 没跑 | `sudo systemctl start usbmuxd` |
| Linux 上 `lockdown pair` 卡住 | 设备锁屏 / 没弹信任框 | 解锁手机重新来 |

---

# 阶段 1 · 设备侧准备

## 1.1 开发者模式

设置 → 隐私与安全性 → 开发者模式 → 打开 → **重启**

## 1.2 关自动锁屏

设置 → 显示与亮度 → 自动锁定 → **永不**

> 设备锁屏时 CoreDevice 隧道会失败（`failed to start CoreDeviceProxy`）。

## 1.3 UDID

```bash
xcrun devicectl list devices        # Mac
pymobiledevice3 usbmux list          # Linux（需插线）
```

---

# 阶段 2 · Mac 侧：编译并安装 WDA

## 2.1 环境

```bash
xcodebuild -version          # 需要 Xcode，且带 iOS 17+ device support
```

## 2.2 拉源码

```bash
git clone https://github.com/appium/appium-ios.git
cd appium-ios/packages/webdriveragent
```

> 老的 `appium/WebDriverAgent` 仓库现在只放预编译包，源码已迁到 `appium-ios` monorepo。

## 2.3 改 bundle id（**必做**）

WDA 默认的 `com.facebook.*` 只有 Facebook 的团队能签，**任何其他团队都签不了**。

```bash
grep -n "PRODUCT_BUNDLE_IDENTIFIER" WebDriverAgent.xcodeproj/project.pbxproj | head
```

改成你自己的，例如 `com.yourcompany.wda.runner`。
（Xcode GUI：选中 `WebDriverAgentRunner` target → Signing & Capabilities → Bundle Identifier）

## 2.4 设签名团队

Xcode → Signing & Capabilities → 勾 `Automatically manage signing` → Team 选你的账号。

命令行：

```bash
xcodebuild build-for-testing \
  -project WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination 'id=<UDID>' \
  -derivedDataPath /tmp/wda-dd \
  -allowProvisioningUpdates
```

## 2.5 产物

```
/tmp/wda-dd/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app
```

## 2.6 装到设备 + 信任证书

**方式 A（最简单，顺带挂 DDI）**

```bash
open WebDriverAgent.xcodeproj
```
选 `WebDriverAgentRunner` scheme → 选 iPhone → **Product > Test**

> 这一步同时完成：编译 + 签名 + 安装 + 信任证书 + 挂载 DeveloperDiskImage（DDI）。

**方式 B（命令行）**

```bash
xcrun devicectl device install app --device <UDID> \
  /tmp/wda-dd/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app
```

**然后在 iPhone 上信任证书**（必需，否则 `UntrustedDeveloper`）：

设置 → 通用 → VPN 与设备管理 → 找到你的开发者账号 → **信任**

## 2.7 确认装好了 + 记下 bundle id

```bash
xcrun devicectl device info apps --device <UDID> | grep -i -E "webdriver|wda"
```

例如 `com.yourcompany.wda.runner.xctrunner`。**启动 WDA 要用这个。**

---

# 阶段 4 · 重签名（7 天到期 / 换机器 / 换 bundle id）

## 4.1 有效期

| 证书类型 | 有效期 | 到期表现 |
|---|---|---|
| 免费个人 Apple ID | **7 天** | WDA 启动即退，日志 `CodeSignatureInvalid` |
| 付费开发者账号 | 1 年 | 同上 |

> 未越狱 iOS 上绕不过去，到期必须重签。

## 4.2 方案 A · appium resigner（推荐）

```bash
npm i -g appium
appium driver install xcuitest
```

**下载预编译 WDA（真机版）**

```bash
appium driver run xcuitest download-wda -- --platform=ios --kind=real --outdir=wda
```

版本对应（下载失败时查这个）：

| WDA 版本 | 仓库 | tag |
|---|---|---|
| ≥ 16.16.0 | `appium/appium-ios` releases | `appium-webdriveragent@<version>` |
| < 16.16.0 | `appium/WebDriverAgent` releases | `v<version>` |

**重签**

```bash
appium driver run xcuitest sign-wda -- \
  --wda-path=./wda/WebDriverAgentRunner-Runner.app \
  --p12-cert=~/certificate.cer \
  --p12-key=~/private.key \
  --bundle-id=com.yourcompany.wda.runner
```

用 `.p12`（从钥匙串导出）：

```bash
P12_PASSWORD=你的密码 appium driver run xcuitest sign-wda -- \
  --wda-path=./wda/WebDriverAgentRunner-Runner.app \
  --p12-file=~/sign.p12 \
  --bundle-id=com.yourcompany.wda.runner
```

描述文件不在默认目录时加 `--profile-dir=/path/to/profiles`。
只看不改：`-- --inspect`

**安装 + 重新信任**

```bash
xcrun devicectl device install app --device <UDID> ./wda/WebDriverAgentRunner-Runner.app
```
iPhone 上再信任一次证书（换证书就要重信）。

## 4.3 方案 B · zsign（纯命令行，Linux 上也行）

```bash
brew install zsign        # 或 https://github.com/zhlyh/zsign/releases

zsign -c sign.p12 -p <密码> -m profile.mobileprovision \
      -o WebDriverAgentRunner-Runner.app ./wda/WebDriverAgentRunner-Runner.app
```

`.cer` + `.key` → `.p12`：

```bash
openssl x509 -in certificate.cer -inform DER -out certificate.pem
openssl pkcs12 -export -in certificate.pem -inkey private.key \
        -out sign.p12 -passout pass:你的密码
```

## 4.4 关键 · 删掉内嵌的 XC framework

```bash
rm -rf WebDriverAgentRunner-Runner.app/Frameworks/XC*.framework
```

> **为什么**：用 `dvt launch`（普通进程方式）拉起时，包里内嵌的 XCTest framework 会让 runner
> 在起 HTTP 服务之前就退出。预编译真机包本来就没有；自己 `xcodebuild test` 装的包通常有。
> 实测带 XC framework 也能跑通，删掉更稳。

## 4.5 验证

```bash
appium driver run xcuitest sign-wda -- \
  --wda-path=./wda/WebDriverAgentRunner-Runner.app --inspect
```

---

# 阶段 5 · 部署到 Linux 主机

## 5.1 安装

```bash
tar -xzf wda-remote-min.tar.gz && cd wda-remote-min
bash setup.sh <设备IP>
```

`setup.sh` 做四件事：
1. 建 venv 装 pymobiledevice3（自动用清华源 + `--only-binary=:all:`，避免源码编译和依赖回溯）
2. 装配对记录到 `~/.local/share/pymobiledevice3/`、`~/.pymobiledevice3/`、`/root/...`（monitor 以 root 跑，要读 root 那份）；**缺记录时会提示路径 A/B**
3. 检查临时端口范围是否与设备的 49xxx 服务端口冲突
4. 试连设备，打印 iOS 版本

设备 IP：`bash find-device.sh`（mDNS 广播）

## 5.2 打开设备的 Wi-Fi 连接（一次性）

```bash
pymobiledevice3 lockdown wifi-connections on --mobdev2-host <设备IP>
```

## 5.3 启动

```bash
sudo bash wifi.sh
```

建 Wi-Fi CoreDevice 隧道 → 通过隧道起 WDA runner → 打印 WDA 地址。**iPhone 不用插 USB。**

## 5.4 验收

```bash
./wda-http.py status
./wda-http.py screenshot proof.png
```

---

# 阶段 6 · 日常使用

```bash
./wda-http.py status            # WDA 状态
./wda-http.py screenshot a.png  # 截图
./wda-http.py elements          # UI 树 XML
./wda-http.py tap 200 400       # 点击
./wda-http.py type "hello"      # 输入
./wda-http.py press home        # home / volumeUp / volumeDown / lock
./wda-http.py window-size       # 屏幕尺寸
./wda-http.py session <bundle>  # 建 session（要 AX 快照必须带 bundle）
```

元素定位：

```bash
./wda-http.py elements | grep -i "设置"
```

---

# 阶段 7 · 故障排查

| 现象 | 原因 | 解法 |
|---|---|---|
| WDA 启动即退，`CodeSignatureInvalid` | 免费账号 7 天到期 | 阶段 4 重签 |
| `UntrustedDeveloper` | 没信任证书 | 设置 → 通用 → VPN与设备管理 → 信任 |
| `No device is answering at <IP>` | 没开 `EnableWifiConnections` / 不同网段 / AP 隔离 | 重跑 5.2；查路由器 |
| 隧道报 `failed to start CoreDeviceProxy` | 设备锁屏 | 解锁 + 关自动锁屏 |
| 隧道好了但 WDA 没起 | WDA 没装 / DDI 没挂 / 签名失效 | 回阶段 1、2；`pymobiledevice3 mounter auto-mount` |
| `GET /source` 返回 0 字节 | session 没带 bundleId | `./wda-http.py session com.apple.Preferences` |
| `Exiting due to IDE disconnection` (code 74) | testmanagerd 拒 DTX 通道 | 改走 CoreDevice 隧道（本方案） |
| 隧道每 11–13 秒重建 | 两个 CoreDevice 隧道同源互相顶替 | 只留一个隧道来源 |
| SSH 转发随机失败 | 设备的 49xxx 服务端口落在临时端口范围 | `sudo sysctl -w net.ipv4.ip_local_port_range="15000 48000"` |
| 设备 IP 变了 | DHCP | 路由器绑静态 IP |
| `pymobiledevice3` 装不上/卡住 | Python 版本 | 用 3.10–3.13（3.14 缺 wheel 触发编译；3.9 触发依赖回溯） |
| WDA 只绑回环，Wi-Fi 直连 8100 超时 | 设备侧行为 | **必须走 CoreDevice 隧道**（本方案） |

---

# 附录 · 命令速查

## Mac

```bash
xcrun devicectl list devices                                    # 设备 + UDID
xcrun devicectl device info apps --device <UDID> | grep -i wda # 已装 WDA 的 bundle id
xcrun devicectl device install app --device <UDID> <app>      # 安装 .app
xcrun devicectl device process launch --device <UDID> --console <bundle>
python3 dump-pair-record.py ~/Desktop/lockdown-records <UDID>   # 导出配对记录
```

## Appium

```bash
appium driver install xcuitest
appium driver run xcuitest download-wda -- --platform=ios --kind=real --outdir=wda
appium driver run xcuitest sign-wda -- --wda-path=./wda/WebDriverAgentRunner-Runner.app \
    --p12-cert=~/certificate.cer --p12-key=~/private.key --bundle-id=com.yourcompany.wda.runner
appium driver run xcuitest open-wda
appium driver run xcuitest image-mounter unmount
```

## Linux 主机

```bash
bash setup.sh <IP>                              # 安装
bash find-device.sh                              # 找设备 IP
sudo bash wifi.sh                               # 启动（无线）
sudo pymobiledevice3 lockdown pair               # 配对（插线时）
pymobiledevice3 lockdown info --mobdev2-host <IP>
pymobiledevice3 lockdown wifi-connections on --mobdev2-host <IP>
pymobiledevice3 mounter auto-mount
pymobiledevice3 developer dvt launch <bundle> --rsd <addr> <port>
./wda-http.py ...
```
