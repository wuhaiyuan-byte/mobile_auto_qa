# AutoQA Studio · iOS 真机接入与 Mac/Mac mini 长期挂载 SOP

> 本文档整理自真机（iOS 18.7 + Xcode 27.2 + AutoQA Studio）完整踩坑实测，覆盖 **新 iPhone 首次配置** 与 **另一台 Mac / Mac mini 长期无人值守挂载** 两套标准操作流程。

---

## SOP 1：新 iPhone 首次配置与接入（约 8 分钟）

### 1.1 iPhone 手机端设置（4 项必开）
1. **连上局域网 Wi-Fi**：确认 iPhone 与 Mac/AutoQA 处于同一网络。
2. **插线信任电脑**：用 USB 数据线连接 Mac，解锁手机，弹窗点 **「信任」** 并输入锁屏密码。
3. **开启开发者模式**：
   - `设置 → 隐私与安全性 → 开发者模式` → 开启（手机会自动重启一次，开机后再次点确认）。
4. **开启 UI 自动化 & 防锁屏**：
   - `设置 → 开发者 → 启用 UI 自动化 (Enable UI Automation)` → **开启**
   - `设置 → 显示与亮度 → 自动锁定` → **永不**

---

### 1.2 Mac 端准备（首次在新 Mac 上执行一次）
在 Mac 终端依次执行：
```bash
# 1. 指向正式版 Xcode（避免 xcodebuild 报 CommandLineTools 错误）
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer

# 2. 安装 USB 端口转发工具 iproxy
brew install libimobiledevice

# 3. 拉取官方 WebDriverAgent（默认 master 分支即可，>= v7.0）
git clone https://github.com/appium/WebDriverAgent.git ~/Documents/WebDriverAgent
```

---

### 1.3 Xcode 首次签名（每台新 Mac / 新 Apple ID 做一次）
1. 打开工程：
   ```bash
   open ~/Documents/WebDriverAgent/WebDriverAgent.xcodeproj
   ```
2. 登录 Apple ID：菜单栏 **`Xcode → Settings... → Accounts`** → 点左下角 **`+`** → 选 `Apple ID` 登录。
   - **避坑**：**不要使用曾经买过付费开发者账号但已过期未续费的 Apple ID**（苹果会锁死其 Team 导致无法签名）；请使用普通免费个人 Apple ID（7 天有效期）或有效付费开发者账号（1 年有效期）。
3. 配置两个 Target 签名：
   - 点左侧栏**最顶部第一行蓝色图标 `WebDriverAgent`**（不要点下面的灰色文件夹）。
   - 在中间 `TARGETS` 依次选中 **`WebDriverAgentLib`** 和 **`WebDriverAgentRunner`**：
     - 切到上方 **`Signing & Capabilities`** → 子标签选 **`All`**
     - 勾选 **`Automatically manage signing`**
     - **`Team`** 选择你的 `xxx (Personal Team)` 或付费 Team
     - 选中 **`WebDriverAgentRunner`** 时，把 **`Bundle Identifier`** 改成唯一标识（如 `com.yourteam.wda.runner`，不要保留默认的 `com.facebook...`）。
4. 改完按 `⌘ + S` 保存，**然后彻底退出 Xcode（`⌘ + Q`）**，后续全部走命令行启动更稳、不会卡死在 `Testing...`。

---

### 1.4 挂载开发者镜像 DDI（核心避坑点）
先检查 iPhone 是否就绪：
```bash
xcrun devicectl list devices | grep -i iphone
```
- 如果显示 **`available (paired)`**：直接进入 1.5！
- 如果显示 **`connected (no DDI)`** 或报错 `AMAuthInstallRequestSendSync failed: 3501 (kAMAuthInstallErrorHTTPUnauthorized)`：
  1. **临时关掉 Mac 的代理 / VPN**（Clash / Surge / 公司 HTTP 代理会拦截苹果 `gs.apple.com` 鉴权导致 3501 报错）；
  2. 保持 iPhone **解锁亮屏**；
  3. 执行以下命令重置守护进程并触发挂载：
     ```bash
     sudo killall -9 usbmuxd remoted 2>/dev/null || true
     xcrun devicectl manage ddis update
     sleep 3 && xcrun devicectl device info apps --device $(idevice_id -l | head -n 1) | head -n 5
     ```
  4. 只要输出 `Apps installed:` 即挂载成功（手机不重启前无需再次挂载，之后可恢复代理）。

---

### 1.5 首次安装 WDA 并在手机上点「信任」
1. 在 Mac 终端用精确 UDID 启动 WDA：
   ```bash
   UDID=$(idevice_id -l | head -n 1)
   xcodebuild -project ~/Documents/WebDriverAgent/WebDriverAgent.xcodeproj \
     -scheme WebDriverAgentRunner \
     -destination "id=$UDID" test
   ```
   - 弹窗提示 `codesign 想要访问钥匙串` → 输入 Mac 开机密码，点 **「始终允许」**。
2. 首次运行会提示 `Developer App Certificate is not trusted`（说明已经安装成功，只差手机信任）：
   - 打开 **iPhone**：`设置 → 通用 → VPN 与设备管理` → 点你的 `开发者 App` → 点 **「信任」**。
3. 回到 Mac 终端再跑一次上面的 `xcodebuild` 命令，看到下面这行即彻底成功：
   ```text
   ServerURLHere->http://192.168.x.x:8100<-ServerURLHere
   ```

---

### 1.6 暴露端口并接入 AutoQA Studio
> **说明**：iOS 17/18 防火墙通常会拦截局域网直连 iPhone 的 8100 端口，统一通过 Mac 的 `iproxy` 转发最稳、延迟最低（~10ms）。

1. **保持上面 WDA 终端不关**，新开一个 Mac 终端标签页（`⌘ + T`）执行：
   ```bash
   iproxy -s 0.0.0.0 8100:8100 & iproxy -s 0.0.0.0 9100:9100 &
   ```
2. 查看 Mac 的局域网 IP：
   ```bash
   ifconfig | grep "inet " | grep -v 127.0.0.1
   ```
3. 打开 **AutoQA Studio → 设备连通中心 → 新增测试设备 → iOS 无线 WDA 连接**：
   - **WDA 控制地址**：填 `<Mac的局域网IP>:8100`（例如 `192.168.1.103:8100`）
   - **实时投屏端口**：`9100`
   - 点击 **「检测并连接 iOS 设备」** → 确认添加即可开始投屏、点击与跑 Midscene 自动化。

---

## SOP 2：另一台 Mac / Mac mini 长期无人值守挂载 SOP

适合将 1 台或多台 iPhone 长期插在闲置 Mac / Mac mini 上，供局域网或远端 AutoQA Studio 7×24 调用。

### 2.1 Mac mini 系统防休眠设置（必做）
在 Mac mini 上打开 **`系统设置`**（或终端一键设置）：
```bash
# 禁止 Mac mini 休眠、关闭硬盘休眠、断电来电自动开机
sudo pmset -a sleep 0 disksleep 0 displaysleep 10 autorestart 1
```
- 建议在路由器中为这台 **Mac mini 绑定固定局域网 IP**（如 `192.168.3.230`），这样 AutoQA 中保存的 iOS 设备地址永不变动。

---

### 2.2 一键启动 + 自动保活守护脚本（单台 iPhone）
在 Mac mini 上创建 `~/start-ios-wda.sh`：

```bash
cat <<'EOF' > ~/start-ios-wda.sh
#!/usr/bin/env bash
set -u

WDA_PROJ="${HOME}/Documents/WebDriverAgent/WebDriverAgent.xcodeproj"
WDA_PORT=8100
MJPEG_PORT=9100
UDID="${1:-$(idevice_id -l | head -n 1)}"

if [ -z "${UDID}" ]; then
  echo "❌ 未检测到 USB 连接的 iPhone，请检查数据线并解锁手机。"
  exit 1
fi

echo "=========================================="
echo "  AutoQA iOS WDA 守护进程"
echo "  UDID: ${UDID}"
echo "  控制端口: ${WDA_PORT} | 投屏端口: ${MJPEG_PORT}"
echo "=========================================="

# 清理残留转发并重新绑定到 0.0.0.0
pkill -f "iproxy.*${WDA_PORT}:8100" 2>/dev/null || true
pkill -f "iproxy.*${MJPEG_PORT}:9100" 2>/dev/null || true
iproxy -u "${UDID}" -s 0.0.0.0 "${WDA_PORT}:8100" >/tmp/iproxy-wda.log 2>&1 &
iproxy -u "${UDID}" -s 0.0.0.0 "${MJPEG_PORT}:9100" >/tmp/iproxy-mjpeg.log 2>&1 &
echo "✅ iproxy 已启动: $(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo 'Mac_IP'):${WDA_PORT}"

# WDA 掉线自动重启循环
while true; do
  echo "[$(date '+%H:%M:%S')] 启动 WebDriverAgentRunner..."
  xcodebuild -project "${WDA_PROJ}" \
    -scheme WebDriverAgentRunner \
    -destination "id=${UDID}" \
    test-without-building 2>&1 | grep -E "ServerURLHere|error:|Test Case|Testing started" || true
  echo "[$(date '+%H:%M:%S')] ⚠️ WDA 退出，5 秒后自动重启..."
  sleep 5
done
EOF
chmod +x ~/start-ios-wda.sh
```

> **注意**：首次在新 Mac mini 上请先执行一次 `xcodebuild -project ~/Documents/WebDriverAgent/WebDriverAgent.xcodeproj -scheme WebDriverAgentRunner -destination "id=$UDID" build-for-testing` 编译产物，之后脚本里的 `test-without-building` 启动只要 **3 秒**，无需每次重新编译！

启动方式（可放后台或 `tmux` / `screen` 里常驻）：
```bash
~/start-ios-wda.sh
```

---

### 2.3 如果 Mac mini 挂多台 iPhone（端口规划）
一台 Mac mini 可以同时插多台 iPhone，只需为每台分配不同的对外端口（手机内部固定 8100/9100）：

| 设备 | UDID | WDA 对外端口 | MJPEG 对外端口 | AutoQA 填写地址 |
| :--- | :--- | :--- | :--- | :--- |
| iPhone #1 | `UDID_1` | `8100` | `9100` | `<MacMini_IP>:8100`（投屏 `9100`） |
| iPhone #2 | `UDID_2` | `8101` | `9101` | `<MacMini_IP>:8101`（投屏 `9101`） |
| iPhone #3 | `UDID_3` | `8102` | `9102` | `<MacMini_IP>:8102`（投屏 `9102`） |

对应转发命令示例（第 2 台）：
```bash
iproxy -u UDID_2 -s 0.0.0.0 8101:8100 & iproxy -u UDID_2 -s 0.0.0.0 9101:9100 &
```

---

### 2.4 如果 AutoQA 服务器在远端/跨网段（SSH 反向隧道）
如果远端 `testagent` 服务器无法直接访问 Mac mini 的局域网 IP，在 Mac mini 上追加一条 SSH 反向隧道（推荐配合 `autossh` 断线自动重连）：
```bash
ssh -N -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -R 8100:127.0.0.1:8100 \
  -R 9100:127.0.0.1:9100 \
  aiagent@<远端AutoQA服务器IP>
```
然后在远端 AutoQA 网页里直接填 **`127.0.0.1:8100`**（投屏端口 `9100`），彻底无视网段隔离。

---

### 2.5 日常维护与常见报错速查

| 现象 | 原因 | 解决方法 |
| :--- | :--- | :--- |
| 过了 7 天突然启动报签名失效 | 免费个人 Apple ID 证书 7 天到期 | 重新跑一次 `xcodebuild ... build-for-testing` 重签（付费开发者账号为 1 年） |
| `connected (no DDI)` / `3501 Unauthorized` | Mac 代理拦了苹果 `gs.apple.com` 或 `remoted` 卡死 | 临时关代理 → `sudo killall -9 usbmuxd remoted && xcrun devicectl manage ddis update` |
| `Developer App Certificate is not trusted` | 新签名未在手机上信任 | iPhone：`设置 → 通用 → VPN 与设备管理` 点信任 |
| `ECONNREFUSED` 但能 `ping` 通 | `iproxy` 没跑或 WDA 终端被关了 | 检查 WDA 终端与 `iproxy` 进程是否在运行 |
| 画面略烫/掉帧 | WDA 默认全分辨率推流 | AutoQA 接入时已自动下发 `quality=45 / scale=50 / fps=20` 无需手动调 |
