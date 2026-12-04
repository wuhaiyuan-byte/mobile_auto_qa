# AutoQA Studio · 项目交接文档 (HANDOVER)

> **最后更新**：2026-12-04  
> **当前最新提交**：`70cf2df` (`main` 与 `origin/main` 已同步)  
> **GitHub 仓库**：`https://github.com/wuhaiyuan-byte/mobile_auto_qa` (`git@github.com:wuhaiyuan-byte/mobile_auto_qa.git`)

---

## 1. 项目概览

**AutoQA Studio** 是一套极简黑白灰（Monochrome `zinc` 色系）全栈 Web 工程平台，用于对 **微信小程序 / 移动端 App** 进行类人黑盒视觉自动化测试。

### 核心能力
1. **多端真机接入与实时投屏点控**
   - **Android (ADB USB / Wi-Fi / 扫码配对 / 6 位配对码)**：支持 `scrcpy-server v3.1` 极速 H.264（WebSocket + JMuxer MSE）与共享热池的低延迟 MJPEG（`scrcpy-server v3.1 → FFmpeg`），支持每台设备独立的「防休眠保活」开关（`wifi_sleep_policy=2` + `deviceidle disable` + 45s 无感心跳）。
   - **iOS (WebDriverAgent v7.0+ 无线/Mac iproxy 桥接)**：通过 `ios://<host>:<wdaPort>` 接入，支持 WDA 9100 原生 MJPEG 代理（不通时自动降级 `/screenshot` 轮询）、自动画质防发烫参数、点击/滑动/Home/左滑返回/解锁/拉起微信（`com.tencent.xin`）。
2. **双模型路由与本地 IPv4 代理**
   - 支持配置 **默认规划模型 (Planning/Default)**、**视觉洞察模型 (Insight)**、**视觉定位模型 (Locate)**，显式点击保存按钮（无自动保存）。
   - 内置 `/api/llm-proxy/:encodedBase/*` 本地 IPv4 代理（强制 `family: 4`），解决 Node 22 `undici` 访问外部网关 IPv6 超时问题。
3. **用例编排与执行台（Test Studio）**
   - 测试脚本与设备**完全解耦**（预览/导出 YAML 不含 `android.deviceId` 或 `ios.wdaHost`，仅在运行时动态注入当前目标设备）。
   - 支持**项目分组管理**、**标准 Midscene YAML 文件/粘贴导入与导出**、内置 **「AI 写用例提示词」** 一键复制模板。
   - 支持实时预览手机画面、实时日志、暂停/继续/终止任务、刷新页面后自动恢复运行中任务（`/api/runs/active`）。
4. **测试报告与导出**
   - 嵌入官方 Midscene 可视化回放报告（`/api/midscene-reports/:filename`）+ 独立黑白灰 HTML / 飞书友好 Markdown / JSON 导出。

---

## 2. 环境与部署信息

| 环境 | 路径 / 地址 | 说明 |
| :--- | :--- | :--- |
| **本机开发服务器** | `/home/opencode/.gemini/antigravity/scratch/miniapp-auto-qa`<br>`http://192.168.3.220:3080` | Linux `x86_64`，系统 Node `v18.19.1`，`ffmpeg` 在 `/usr/bin/ffmpeg`，`adb` 在 `/home/opencode/opencode/android-sdk/platform-tools/adb` |
| **远端生产服务器** | `/opt/miniapp-auto-qa`<br>主机 `testagent`，用户 `aiagent`，端口 `3080` | 已配置 `systemd` 服务 `autoqa.service`（`/etc/systemd/system/autoqa.service`） |
| **iOS 桥接机（Mac）** | MacBook Air (`192.168.3.227`) + iPhone XS Max (`192.168.3.40`, iOS `18.7.12`, UDID `00008020-001C181811A3002E`) | WDA 工程位于 `/Users/chimaoshu/Documents/WebDriverAgent/WebDriverAgent.xcodeproj`，通过 `iproxy -s 0.0.0.0 8100:8100 & iproxy -s 0.0.0.0 9100:9100 &` 暴露给 AutoQA |

### 隔离运行时目录（`.runtime/`，已 gitignore）
所有跨机器易出差异的运行时工具统一隔离在 `.runtime/` 下：
- `.runtime/node22/`：隔离版 Node `v22.14.0` + npm `10.9.2`（供 `@midscene/cli` 和远端 `systemd` 使用）
- `.runtime/platform-tools/adb`：Google 官方 Linux `platform-tools`（自带 OpenScreen mDNS，解决 Ubuntu `apt` 版 `adb` 裁掉 mDNS 导致扫码配对失败的问题）
- `.runtime/scrcpy-server-v3.1`（兼容 Android 15 / 荣耀 MagicOS，兜底 `v2.7`）
- `.runtime/midscene/`：官方 `@midscene/cli@1.18.3` + `@midscene/android` + `@midscene/ios`

---

## 3. 代码目录结构

```text
miniapp-auto-qa/
├── server/
│   ├── index.js            # Express 主服务、REST API、WebSocket 升级、Midscene YAML 生成与执行调度、IPv4 LLM 代理
│   ├── adb.js              # Android ADB 封装（自动探测 ADB 路径、mDNS、配对、保活、截屏、触控）
│   ├── scrcpyStream.js     # scrcpy-server v3.1 共享会话热池（15s 复用、Annex-B NAL 分帧、静止画面 120ms 补帧、2 次自动重试）
│   ├── iosWda.js           # iOS WebDriverAgent HTTP 客户端（/status、会话与画质调优、W3C 触控、9100 MJPEG 代理与截屏降级）
│   ├── visionRunner.js     # Node 18 IPv4 HTTPS 请求工具与兜底视觉执行器
│   ├── store.js            # 原子化 JSON 持久化（读写 data/store.json，已 gitignore）
│   └── reportExporter.js   # 独立 HTML / Markdown 报告导出器
├── client/                 # React 18 + Vite 5 + Tailwind CSS v3 + Lucide React
│   └── src/
│       ├── api.ts          # 前端 API 客户端
│       ├── types.ts        # 全局 TypeScript 类型定义
│       └── components/
│           ├── Sidebar.tsx         # 左侧导航 + 左上角版本号/Git BUILD 徽章 + 全局运行控制条
│           ├── OverviewPage.tsx    # 工作台概览
│           ├── DevicesPage.tsx     # 设备连通中心（默认 fit 65vh 小尺寸预览、防休眠保活开关、折叠画面设置）
│           ├── AddDeviceWizard.tsx # 3 步新增设备向导（扫码 / 6 位配对码 / Wi-Fi 直连 / USB / iOS WDA）
│           ├── ScrcpyPlayer.tsx    # JMuxer MSE H.264 播放器（含 onReady 队列防 4ms 竞态黑屏、fast 底图、看门狗）
│           ├── ModelsPage.tsx      # 双模型路由配置（每个卡片独立「保存」按钮）
│           ├── TestStudioPage.tsx  # 用例编排与执行台（项目分组树、设备解耦 YAML、导入导出、AI 提示词助手）
│           └── ReportsPage.tsx     # 报告列表 + 官方 Midscene 回放 iframe（minWidth 1040px + 宽屏切换）
├── deploy/
│   ├── setup.sh            # 新服务器一键初始化部署脚本
│   ├── update.sh           # 一键平滑更新脚本（自动 HTTP/1.1 拉代码、补装 platform-tools/scrcpy/@midscene/ios、npm install、构建、重启 systemd）
│   └── autoqa.service      # systemd 服务模板（PATH 优先 .runtime/platform-tools 与 .runtime/node22）
├── docs/
│   └── IOS_WDA_SOP.md      # 新 iPhone 首次配置 & Mac/Mac mini 长期挂载完整 SOP
├── data/                   # 运行时持久化数据（store.json 等，严禁提交到 Git）
├── DEPLOY.md               # 部署说明
└── HANDOVER.md             # 本文档
```

---

## 4. 常用开发与运维命令

### 本机开发与重启
```bash
cd /home/opencode/.gemini/antigravity/scratch/miniapp-auto-qa

# 构建前端（修改 client/ 后必须执行）
cd client && npm run build && cd ..

# 启动服务（默认 3080 端口）
npm start
```

### 远端服务器一键更新
```bash
bash /opt/miniapp-auto-qa/deploy/update.sh
```
*(若需排查远端日志：`sudo journalctl -u autoqa -n 50 --no-pager`)*

---

## 5. 关键设计约束与已解决的经典坑（接手必读）

1. **严格视觉与交互约定（用户明确要求）**
   - 保持极简黑白灰（`zinc`）工程风格；不要在页面顶部加 `MODELS // ...` 这类英文副标题 kicker。
   - **模型配置页**：保持显式手动点击「保存」按钮（显示「已保存」），**不要改回自动保存**。
   - **设备连通中心**：右侧手机预览默认 `fit`（`65vh`）适应窗口尺寸；画面设置默认折叠。
   - **安全红线**：`data/store.json`、`.env`、`.runtime/` 绝不提交到 Git；日志和回复中不要打印用户的 API Key。
2. **投屏防黑屏与低延迟关键实现**
   - `scrcpyStream.js` 使用 `scrcpy-server v3.1` + `profile=1,max-bframes=0` + Annex-B 完整 NAL 分帧 + **冷/热启动 120ms 静止画面补帧**。
   - `ScrcpyPlayer.tsx` 必须通过 `preReadyQueue` 等待 `JMuxer` 的 `onReady`（`MediaSource sourceopen`）后再喂热池 4ms 发来的首帧，否则会黑屏。
   - `/api/devices/:serial/stream`（MJPEG）共享同一个 `scrcpy-server v3.1` 热池 + `lastJpegCache` 内存最近帧缓存（热切换首帧 <10ms），`/screenshot?fast=1` 也直接命中该缓存（~4ms）。
3. **设备身份严格隔离**
   - `/api/devices/reconnect` 与 `/api/devices/pair` **严禁**使用 `connectable.length === 1 ? connectable[0] : null` 兜底（曾导致离线 vivo 重连时劫持在线荣耀的 mDNS 实例）。
4. **远端部署与网络坑**
   - 远端服务器拉取 GitHub 需强制 `git -c http.version=HTTP/1.1`；`deploy/update.sh` 需用 `[ -f /etc/systemd/system/autoqa.service ]` 而非 `systemctl | grep -q`（避免 `set -o pipefail` 下 `SIGPIPE` 误判）。
   - Ubuntu `apt install adb` 裁掉了 OpenScreen mDNS，因此 `setup.sh` / `update.sh` 强制下载官方 `.runtime/platform-tools/adb`。
5. **iOS WDA 已知特性**
   - iOS 18.7 拦截外部直接访问手机 Wi-Fi 8100，统一通过 Mac 端 `iproxy -s 0.0.0.0 8100:8100 & iproxy -s 0.0.0.0 9100:9100 &` 转发；若 9100 未通，`server/iosWda.js` 会自动降级每 350ms 轮询 `8100/screenshot`。
   - 详细 Mac / Mac mini 挂载、DDI `3501` 代理鉴权坑、7 天免费签名续签见 [docs/IOS_WDA_SOP.md](file:///home/opencode/.gemini/antigravity/scratch/miniapp-auto-qa/docs/IOS_WDA_SOP.md)。

---

## 6. 后续可扩展方向（供下一位 Agent 参考）
- **iOS 实机完整跑通 Midscene 用例验证**：目前 iOS WDA 投屏与连接已通，可协助用户用 `@midscene/ios` 跑通一条完整的微信小程序自动化测试并验证报告回放。
- **9100 原生 MJPEG 流畅度优化**：检查 Mac 端 `iproxy 9100:9100` 与 WDA `MJPEG_SERVER_PORT=9100` 连通性，减少 8100 `/screenshot` 轮询刷屏。
- **批量执行 / 定时任务**：在「用例编排与执行台」支持按项目分组一键批量顺序执行多个套件。
