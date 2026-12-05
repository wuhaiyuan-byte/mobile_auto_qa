# iPhone 无线连接

平台现在支持**不用插 USB、不用 Mac**地接入 iPhone —— 平台会自动建无线隧道并接管 iPhone 上的
WebDriverAgent，之后 iPhone 和 Android 设备一样可以跑盲测、拍报告。

底层用的是已经验证过的方案 [`vendor/wda-remote-min`](vendor/wda-remote-min/)，
本文只讲**平台怎么用它**、以及它的边界。

---

## 一分钟上手

### 新设备：注册新 iPhone（推荐）

只需要一个文件 —— **`<UDID>.plist`（lockdown 配对记录）**：

1. **拿到配对记录**
   - 有 Mac：`python3 dump-pair-record.py <目录> <UDID>`
   - 无 Mac：iPhone 插一次 USB 到任意 Linux 主机 → `sudo pymobiledevice3 lockdown pair`
     → 手机点「信任此电脑」→ 记录自动存到 `~/.local/share/pymobiledevice3/<UDID>.plist`
2. 平台 → **设备连接中心** → **新增测试设备** → **注册新 iPhone**
3. 上传该 `.plist`（拖进去也行）
4. 填 iPhone 的 Wi-Fi IP → **探测**
5. 平台自动认出：设备名 / iOS 版本 / **WDA 包名** / **签名身份** / 开发团队
6. **注册并连接** → 30~90 秒建隧道，iPhone 出现在设备列表里

> 设备名、WDA 包名、签名身份都是**自动发现的**，不需要你填。
> 哪怕新机签的是另一个 bundle id、另一张证书，平台也认得出来，
> 并把「签名身份」显示出来让你确认签的是谁。

### 已有设备：iPhone 无线连接

1. **平台侧准备**（一次性，见下文「部署」）
2. iPhone 上打开 **开发者模式**、**无线连接（EnableWifiConnections）**、**关掉自动锁屏**
3. 平台 → **设备连接中心** → **新增测试设备** → **iPhone 无线连接**
4. 扫描到设备 → 选中 → **建立无线连接**（30~90 秒）
5. 连通后 iPhone 出现在设备列表里，和 Android 设备一样用

### 已有 WDA 地址：iOS 已有 WDA 地址

你在 Mac + Xcode 里已经跑起 WebDriverAgent 时，直接填 `IP:8100` 即可。

---

## 它是怎么工作的

```
本机 --Wi-Fi--> iPhone:62078 (lockdown over Wi-Fi)
  └─> CoreDeviceProxy ──> 内核 TUN (设备侧 fdXX::1)
       └─> WDA HTTP API (设备内 8100)
```

iOS 的 WDA **只绑设备回环**，Wi-Fi 直连 8100 会被丢 SYN。
CoreDevice 隧道是唯一能到达设备回环的通路，所以「无线连接」这一步是必须的，
不是平台绕圈子。

隧道建好后，设备在主机上表现为一个**真实可路由的 IPv6**
（TUN 侧 `::2` 是本机，同前缀的 `::1` 就是设备），平台随后就能直接
`http://[fd00::1]:8100` 访问 WDA —— 不需要任何额外的转发/代理。

> 地址推算规则与 `vendor/wda-remote-min/wda-http.py` 完全一致：
> `ip -6 addr show` 里匹配 `inet6 (fd[0-9a-f:]+)::2/\d+`，设备侧就是同前缀的 `::1`。

---

## 平台做了什么改动

| 层 | 改动 |
| :--- | :--- |
| `server/iosWireless.js` | 新增。托管隧道进程、解析 WDA 地址、暴露连接生命周期 |
| `server/iosRegister.js` | 新增。配对记录校验/安装 + 设备与 WDA 签名探测 |
| `server/iosWda.js` | 支持 IPv6（`family: 4` → 按地址自适应）、`ios://` 序列号解析带方括号 |
| `server/index.js` | 新增 7 个 API；Midscene YAML 的 `ios.wdaHost` 自动加方括号 |
| `client/src/components/AddDeviceWizard.tsx` | 新增「iPhone 无线连接」+「注册新 iPhone」两个入口 |
| `client/src/components/DevicesPage.tsx` | 设备列表里显示活跃的无线隧道会话，可一键断开 |
| `deploy/setup.sh` | 新增第 7 步：装 pymobiledevice3、配对记录、avahi-utils |

### 为什么 YAML 里要加方括号

Midscene 内部按 `http://${wdaHost}:${wdaPort}` 拼 URL。
IPv6 字面量在 URL 里必须写成 `[fd00::1]`，否则 `new URL()` 直接抛 **Invalid URL**
（这是实测踩到的：没加方括号时任务在 0.5 秒内就失败了）。

平台的 `iosWda.toUrlHost()` 负责这件事，调用方不用操心。

---

## API

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/ios/wireless/preflight` | 自检：配对记录 / pymobiledevice3 是否就位 |
| `GET` | `/api/ios/wireless/scan` | mDNS 扫描局域网里的 Apple 设备 |
| `POST` | `/api/ios/wireless/connect` | 发起连接，返回 `connectionId`（异步） |
| `GET` | `/api/ios/wireless/status/:id` | 轮询进度 |
| `GET` | `/api/ios/wireless/connections` | 列出所有会话 |
| `POST` | `/api/ios/wireless/disconnect/:id` | 断开 |
| `POST` | `/api/ios/register` | 校验并安装配对记录（`<UDID>.plist`） |
| `GET` | `/api/ios/register/probe` | 探测设备信息与 WDA 签名 |

建隧道要 30~90 秒，所以是「创建 + 轮询」而不是一个长连接。

---

## 部署

```bash
bash deploy/setup.sh
```

第 7 步会做三件事：

1. 建 venv 装 `pymobiledevice3`（`~/.venvs/pymobiledevice3`）
2. 把配对记录复制到 `~/.local/share/pymobiledevice3/`
3. 装 `avahi-utils`（mDNS 扫描要用）

### root 是必需的

**只有一处需要 root：建内核 TUN。** 其余全部普通用户权限。

平台服务建议直接以 root 跑：

```bash
sudo .runtime/node22/bin/node server/index.js
```

平台会自动判断当前是否 root：已是 root 就直接执行 `wifi.sh`，否则用 `sudo` 提权。
两者都失败时会给出明确提示，不会静默卡住。

### 配对记录

配对记录绑定的是**设备**而不是某台电脑 —— 复制到任何主机都能用。
但它等同于「这台电脑被 iPhone 信任过」，**别放公开仓库**
（`.gitignore` 已排除 `vendor/wda-remote-min/pair-record/`）。

没有配对记录时：iPhone 插一次 USB 到本机，跑 `pymobiledevice3 lockdown pair`，
手机点「信任此电脑」。

---

## 已知边界

| 现象 | 原因 / 处理 |
| :--- | :--- |
| `建立无线隧道需要 root 权限` | 平台服务没 root。用 `sudo` 启动服务 |
| `No device is answering at <IP>` | 设备没开「无线连接」，或不在同一网段 |
| `隧道报 failed to start CoreDeviceProxy` | 设备锁屏了 —— 建隧道前必须解锁 |
| 隧道好了但 WDA 没起 | 设备上没装 WDA，或 DDI 没挂载 |
| WDA 签名失效 | 免费 Apple ID 签的 WDA 只有 7 天，需重签（见 `RESIGN-SOP.md`） |
| 设备掉线 | iPhone 息屏后系统会关无线连接 —— 建议关掉自动锁屏 |

---

## 手工排查

```bash
cd vendor/wda-remote-min

# 手工跑一遍完整流程（平台内部就是干这个）
sudo bash wifi.sh

# 隧道日志
cat /tmp/tun-wifi.log

# 直接问 WDA
./wda-http.py status
./wda-http.py screenshot /tmp/s.png
```

平台调用的是同一个 `wifi.sh`，所以手工能跑通，平台就能跑通。
