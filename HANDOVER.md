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
│           └── ReportsPage.tsx     # 报告列表 + 应用地图式业务报告 + 官方 Midscene 回放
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

---

## 7. 2026-12-05 当前交接状态

### 用户最终产品目标

用户希望测试报告接近 [mobile-agent-testers](https://pierridotite.github.io/mobile-agent-testers/) 的 App Map 体验，报告面向产品、测试和业务人员阅读。报告需要让用户清楚知道测了什么、实际做了什么、每一步结果是什么。

必须遵循以下产品要求：

1. 测试提示步骤与 AI 实际执行步骤必须分开。一个提示步骤可能产生大量真实动作，报告要按真实执行过程拆解。
2. 默认报告使用应用地图视图。手机画面作为主要节点，画面之间用清晰的直线连接。
3. 连线只显示 `Step 01`、`Step 02` 这类步骤编号。不要在线上放长文本，也不要使用弯曲、复杂的连线。
4. 手机画面下方显示一句简短、易懂的业务动作说明。
5. 隐藏 `Planning`、`Locate`、`Action Space`、坐标、模型、重试、截图等技术信息。滑屏、连续上滑、滚动等底层动作要整理成“继续浏览页面内容”“浏览到底部”等业务语言。
6. 不要把“执行画面前”和“执行画面后”作为用户可见的主要文案。画面统一用“画面 1”“画面 2”或业务语意命名。
7. 语意整理需要批量调用模型，一次处理整份报告。用户主动点击“整理业务动作”后才调用模型，避免页面打开时自动发送报告内容。
8. 语意整理结果必须成为报告展示数据的一部分。刷新页面后仍然要保留，业务步骤数量和文案要跟随整理结果。
9. 画布必须支持鼠标拖拽、`+`、`−`、适配和鼠标滚轮缩放。
10. “全屏”必须调用浏览器原生 Fullscreen API，进入真正的全屏地图。
11. 点击手机画面后显示该画面相关的动作、进入动作、离开动作和结果。
12. 后续 Excel 导出要基于整理后的业务步骤，包含步骤编号、业务动作、画面、结果、耗时、设备和失败原因。

### 已完成的报告改造

当前未提交的修改涉及：

- `server/index.js`
  - 从 Midscene HTML 的 `midscene_web_dump` 和 `midscene-image` 中解析真实任务、截图和动作。
  - 新增 `GET /api/midscene-reports/:filename/flow`。
  - 新增 `POST /api/midscene-reports/:filename/semantics`。
  - 过滤 `Planning` 节点。
  - 去重连续重复截图。
  - 支持批量语意整理。
  - 服务端内存缓存语意整理结果。
  - 画面标题已改为“业务画面”。
- `client/src/api.ts`
  - 新增 Flow 和批量语意整理请求。
- `client/src/types.ts`
  - 新增 `ReportFlow`、`ReportFlowNode`、`ReportSemanticSummary`。
- `client/src/components/ReportsPage.tsx`
  - `卡片 Flow` 作为默认 Tab。
  - 当前实现已经改成应用地图样式。
  - 画面节点横向排列。
  - 画面之间使用直线，并显示 `Step NN`。
  - 支持画布拖拽、缩放、适配、滚轮缩放。
  - 支持点击画面查看关联动作。
  - 支持“整理业务动作”。
  - 支持浏览器原生全屏。
  - 保留官方回放、结构化明细和 Excel 预留 Tab。

### 真实盲测记录

已创建并执行测试计划：

- 测试计划名称：`特爱测试1205`
- 计划 ID：`suite-1796439460483`
- 项目：`盲测报告`
- 目标：自主探索特爱服务号主要入口、核心内容和基础可用性。
- 禁止动作：支付、发消息、提交订单、修改个人资料和不可逆操作。
- 设备：`vivo V2417A`
- 执行设备：`192.168.3.78:43763`
- 报告 ID：`rep-1796439819596`
- 官方报告文件：`autoqa-rep-1796439819596-2026-12-05_03-03-41-bc84f54a.html`
- 执行状态：`passed`
- 执行耗时：约 `158.87s`
- Midscene 原始画面节点：`12`
- Midscene 原始动作节点：`11`
- 测试提示步骤数量：`1`

批量语意整理后的业务动作包括：

1. 进入特爱服务号主页
2. 浏览首页关键功能入口
3. 进入健康资讯页面
4. 进入会员中心页面
5. 进入在线问诊页面
6. 进入预约挂号页面
7. 进入我的订单页面
8. 进入消息通知页面
9. 切换至工具百宝箱
10. 浏览工具百宝箱功能列表
11. 确认各页面加载正常

查看报告：

```text
http://192.168.3.220:3080
测试报告 → 特爱测试1205 → 卡片 Flow
```

### 已知问题和接手顺序

> 2026-12-05 第二轮（P0 报告产品化）已完成下列第 1/2/3/4/5/7 项，详见第 8 节。

1. ~~先打开 `特爱测试1205`，检查默认 `卡片 Flow` 是否显示应用地图，而不是旧版线性卡片。~~ ✅ 已完成，默认 Tab 为「卡片 Flow」。
2. ~~点击“整理业务动作”后刷新页面，确认整理后的业务动作仍然存在。~~ ✅ 已完成：整理结果持久化到 `data/store.json` 的 `reportSemantics`，服务重启后依然保留，并同步写入报告记录的 `businessSteps`。
3. ~~检查滚轮缩放是否真正作用于地图容器。~~ ✅ 已完成：改用非 passive 的 `wheel` 监听（`preventDefault` 生效），并新增缩放百分比指示、`+` / `−` / `适配`。
4. ~~检查全屏按钮是否进入浏览器原生全屏。~~ ✅ 已完成：全屏元素改为包含工具栏的容器，全屏内提供「退出全屏」按钮，`Esc` 由浏览器原生处理，`fullscreenchange` 事件同步按钮状态。
5. ~~检查直线 Step 编号是否与业务动作一一对应。~~ ✅ 已完成：服务端先把连续动作合并为「业务步骤」，Step NN 与业务动作严格 1:1。
6. 检查首个画面和最后一个画面。报告要表达测试起点、实际路径和最终结果，避免只展示截图而没有结果说明。 → **部分完成**：首画面标注「起点」，末画面文案为「本次测试执行完毕」，失败报告顶部展示失败原因。
7. ~~结构化明细仍然使用原始提示步骤。~~ ✅ 已完成：「结构化明细」优先展示业务步骤明细，原始提示步骤 / 模型路由 / 运行日志收进默认折叠的「技术明细」区块。
8. Excel 导出尚未实现。下一步应基于语意整理后的业务步骤实现 `.xlsx` 导出，并保持报告页的 Excel Tab 与真实下载动作一致。 → **待办**
9. 报告 HTML 导出目前还是原有表格布局。后续应补充应用地图和业务步骤摘要版 HTML 导出。 → **待办**
10. 当前服务使用前台持续会话运行。重启服务时执行 `node server/index.js`，并验证 `http://192.168.3.220:3080` 返回 `HTTP 200` 后再告诉用户可查看。

### 重要工作方式

- 用户明确要求先实际验证，再告知结果。不要只说“已经完成”而没有检查浏览器地址、服务状态和真实报告。
- 用户不满意此前多次报告页面不可访问、功能未真正验证和仍按原始步骤展示的问题。接手后必须先打开真实报告做 UI review，再继续改代码。
- 不要把技术验证结果直接当成产品交付结果。需要从产品、测试和业务人员视角检查文案、步骤粒度、结果表达和阅读路径。
- 修改前端后执行 `npm --prefix client run build`。
- 修改服务端后执行 `node --check server/index.js`。
- 真实设备测试要先确认 `/api/devices` 显示设备 `online: true`，使用当前实际 `serial`，因为无线 ADB mDNS 端口会变化。
- 用户的 API Key 不得出现在日志、回复或交接文档中。

---

## 9. 2026-12-05 第三轮：修正「截图与步骤对不上」的根因（已完成）

### 9.1 问题现象

用户反馈：「进入一个画面的时候，我的截图都不是应该对应的画面」。实测确认报告里的 12 张画面里有 4 张是坏帧。

### 9.2 根因（读 `@midscene/core` 源码 + 逐帧比对 34 帧实图确认）

Midscene 每个动作会产生**两帧**截图：

| 帧 | 来源 | 抓取时机 | 质量 |
| :--- | :--- | :--- | :--- |
| A | Action Space 的 `recorder`（`timing: after-calling`） | 点击**瞬间** | 坏帧：转场动画 / webview 首屏 / 空白（灰度 std 17~21） |
| B | 之后的 Planning `recorder` / Action Space `uiContext` | 动作完成后数秒 | 好帧：已渲染（灰度 std ≥ 28） |

源码 `task-runner.ts`：

```js
// Action Space 执行完立刻截图，不等页面渲染
const screenshot = await this.captureScreenshot();
this.attachRecorderItem(task, screenshot, 'after-calling');
```

且**下一个 `Planning` 任务的 `uiContext` 直接复用这张 A 帧**（实测两者 `screenshot.id` 完全相同）——所以 AI 看到的就是坏帧。

### 9.3 真实后果（不只是显示问题）

坏帧喂给 AI 之后，T24 规划任务的 thought 原文：

> "The current screenshot shows a blank white page … **confirming that 专家课堂 also failed to load (same pattern as the previous two attempts)** … **Since all three core content pages under 专业喂养 failed to load**, I should now try a different navigation path"

→ AI 误判 3 个页面全部加载失败（实际都正常）→ 放弃探索 → 改点「工具百宝箱」（但当前在直播间页，没有底部导航）→ Locate 失败 → Action Space `cancelled` → **「工具百宝箱」这一步根本没执行**。

### 9.4 本轮改动

**服务端 `server/index.js`**

1. 新增 `parseMidsceneReport()`（替代 `readMidsceneFlow`）：
   - 逐任务解析，区分「Planning 产出计划」与「Action Space 真正执行」；
   - 每帧记录 `afterCalling` 角色与 `capturedAt`；
   - 动作描述四级兜底：`locate.description` → `locate.prompt` → `param.description` → `output.log`；
   - 结果按 mtime 缓存（`midsceneFlowCache`）。
2. 新增 `measureFrameContent()`：用 ffmpeg 解码缩略图算灰度标准差，判定「空白 / 未渲染完成」（阈值 `BLANK_FRAME_STD = 25`；实测坏帧 17~21，好帧 ≥ 28）。没有 ffmpeg 时退回「JPEG 体积 vs 中位数」启发式。
3. `buildBusinessSteps()` 重写选帧规则：
   - 起点 = 整份报告最早的一张**可用**帧；
   - 每个成功动作的结果画面 = **动作之后 ≥ `SETTLE_WINDOW_MS` (2000ms) 的第一张可用帧**（页面已渲染完成）；
   - 没有更晚的帧时（例如最后一个动作）才退回「动作瞬间那一帧」，前提是它本身不空白；
   - 动作未被执行（定位失败 / cancelled）→ `from === to`，不产生连线，步骤表如实标「未执行」。
   - **注意**：2000ms 是**选图**用的时间窗口，不是给测试增加的等待，不会拖慢测试。
4. 每个步骤新增 `loadingState`（`blank` / `ok`）——动作瞬间那一帧是不是空白。
5. 修复变量遮蔽 bug：`/semantics` 里 `const parsed = extractJsonArray(content)` 覆盖了外层的 `parsed`，导致整理结果被写进 `reportSemantics["undefined"]`。
6. `/flow` 额外返回 `frameId`，便于校验。

**前端 `client/src/components/ReportsPage.tsx`**

- 画面下方文案改为**到达语义**：画面 N 展示「把用户带到这个画面的那一步」的文案，截图与文案永远指向同一件事；
- 业务步骤表新增「打开时有空白/加载中画面」琥珀色徽章；
- 未执行的步骤显示「未执行」与失败原因。

**语义整理提示词**

- 输入增加 `loadingHint`（打开瞬间是空白/加载中）；
- 要求模型结果描述**最终状态**并补充「打开时短暂白屏，稍后内容正常显示」，不要写成「内容未完全显示」。

### 9.5 实测结果

| 报告 | 画面 | 步骤 | 空白画面 | 映射异常 |
| :--- | :--- | :--- | :--- | :--- |
| `rep-1796439819596`（passed） | 11 | 11 | **0** | 0 |
| `rep-1796439485785`（failed） | 4 | 4 | **0** | 0 |

业务步骤文案与截图已逐一核对一致（例：`画面3` = 敏宝知识大全页 + 「查看敏宝知识大全」）。

报告里现在会如实出现三条加载表现发现：

- Step 02 查看敏宝知识大全 —— 打开时短暂白屏，稍后内容正常显示
- Step 05 查看追长知识大全 —— 打开时短暂白屏，稍后内容正常显示
- Step 08 查看专家课堂 —— 打开时短暂白屏，稍后内容正常显示

以及一条未执行：Step 09 点击工具百宝箱标签 —— 未执行（定位失败）。

### 9.6 真机实测：加载耗时数据（本轮实测，用于定阈值）

设备：vivo V2417A `192.168.3.78:33325`，微信「特爱服务号」页面。方法：`adb exec-out screencap` 轮询采样，
用 ffmpeg 解码算灰度标准差判定「空白 / 有内容」（阈值 25）。脚本：`.review/measure.cjs`、`.review/measure-repeat.cjs`。

**「点开敏宝知识大全」5 轮复测**（内容页 std>60 判定可见）：

| 轮次 | 内容页可见耗时 |
| :--- | :--- |
| 1 | 2632ms |
| 2 | 2641ms |
| 3 | 2661ms |
| 4 | 2701ms |
| 5 | 2825ms |
| **中位数** | **2661ms（±100ms）** |

**更细的一次采样抓到了中间态**（`.review/measure/B-敏宝知识大全-*.jpg`）：

```
  519ms  std=32.6   仍是下拉菜单（页面还没切）
  971ms  std=10.8   ← 纯白屏（webview 首屏，顶部有绿色加载进度条）
 1463ms  std=11.2   ← 仍白屏
 2881ms  std=71.3   内容完整呈现
```

**结论（重要）**：

1. 白屏**不是采集artifact，是被测应用的真实表现** —— 画面里能看到 webview 的加载进度条。
2. 打开**外部内容页**（敏宝知识大全 / 追长知识大全 / 专家课堂→直播间）约 **2.7s 内容才可见**，其中约 1s 是纯白屏。
3. **本地页面没有这个问题**：点「专业喂养」下拉 ~0.5s 即出（无白屏），返回服务号主页 ~0.5s（无白屏）。
4. 因此这正是「刷新速度本身就是测试的一部分」应当被**上报**的内容，而不是用固定 sleep 掩盖掉。

**建议阈值（待产品确认）**：≤1s 正常；1–3s 偏慢（记为体验问题）；>3s 严重（明确 bug）。

### 9.7 设备可靠性：无线调试会自己断

实测这台机器的无线调试在息屏后会被系统自动关闭（adb 端口直接消失、mDNS 不广播）。
只做 `wifi_sleep_policy=2` + `deviceidle disable` **挡不住**。

本轮已加（`server/adb.js` + `server/index.js`）：

- `prepareDeviceForRun()`：唤醒屏幕 → 解除锁屏 → `svc power stayon true` → 延长 `screen_off_timeout` → Wi-Fi/Doze 保活，
  并用 `dumpsys power`（`mWakefulness=Awake`）校验屏幕确实亮着；跑完由 `restoreDeviceAfterRun()` 恢复原策略。
- `reconnectDevice()`：先用记录的 `ip:port` 直连；端口被重置时用 mDNS 重新发现（可跨端口变化）。
- `isDeviceOnline()`：在线判定。
- 真机任务启动前做**预检**（不在线则自动重连），结果写进运行日志。
- 45s 心跳里对掉线的保活设备自动重连，端口变化时同步更新设备记录。

> ⚠️ 操作提醒：这台机器**息屏 = 无线调试断开**。跑测试前需要手机点亮；平台已加常亮兜底，但手机被手动锁屏仍会断。

### 9.8 仍未解决（需要真机 + 执行层改造）

**AI 仍然会吃到坏帧**，因此仍可能误判、丢步骤。原因在 Midscene 上游：Planning 复用上一帧。

- Midscene 1.18.3 **没有**原生的「等画面稳定」能力（已 grep 确认无 `waitForStable` / `isStable` / `screenStable`）。
- 候选方案 A（推荐）：patch 沙箱内 `.runtime/midscene/node_modules/@midscene/android` 的 `screenshotBase64()`，做成「连续两帧一致才返回、上限 N ms」，并把等待时长写入 side-channel，用于精确测量加载耗时。需配套幂等 patch 脚本 + `deploy/update.sh` 自动 re-apply。
- 候选方案 B：YAML 里在每个 AI 步骤后插 `sleep`（`test-runner-compat.js` 支持 `sleep` 节点），盲等、拿不到耗时、可能仍不够。
- 候选方案 C：`aiWaitFor`（有 timeout、语义化），但每步多一次模型调用，且只能等「指定元素」。
- 无论选哪个，**阈值应由产品定**：慢加载多少算缺陷（当前默认 ≤800ms 正常、≤2.5s 偏慢、>2.5s 记为缺陷）。

### 9.9 本轮新增的验证脚本（`.review/`，已 gitignore）

| 脚本 | 用途 |
| :--- | :--- |
| `frames.cjs` | 把报告里的全部截图按时间顺序抽成图片 + 元信息 |
| `sheet.mjs` | 生成带标注的 contact sheet，用于人工核对画面 |
| `loadtime.cjs` | 量化每次跳转的动作后首帧是否空白、持续多久 |
| `verify-pairing.cjs` | 校验地图选中的每一帧都不是空白、步骤映射自洽 |
| `review2.mjs` / `organize.mjs` | 浏览器端端到端回归（缩放 / 全屏 / 整理业务动作 / 刷新持久化） |

---

## 12. 2026-12-05 第六轮：盲测三段式（探索 → 规划 → 执行）

### 12.1 为什么要改

原来的盲测被压成**1 个 `ai` 步骤 + 一句 prompt**，"探索 → 规划 → 执行"全塞在 Midscene 的 Planning 循环里。
结果：报告只有「实际走了什么」，看不出「这个小程序有什么」和「我们打算测什么」，而且每次跑的路径都不同（不可回归）。

新流程：

```
盲测主题（固定）+ 档位
   ↓
① 探索摸底   → 内容清单（事实：机器真的点到了什么）
   ↓
② 规划       → 两层步骤：业务标题（给人看）+ 可执行指令（给机器跑）
   ↓
③ 按计划执行 → 每步结果 + 加载表现
   ↓
报告三段对齐：探索发现 / 规划步骤 / 执行结果
```

### 12.2 三档深度

| | 初步 light | 中度 medium | 深度 deep |
| :--- | --- | --- | --- |
| 动作轮数上限 | 8 | 16 | 32 |
| 探索时间预算 | 45s | 100s | 240s |
| 每个入口点开几个 | 2 | 6 | 不限 |
| 最大点击层数 | 2 | 3 | 不限 |
| 规划步数 | 3–4 | 5–8 | 10–20 |
| 覆盖要求 | 只覆盖最核心路径 | 每个一级入口各一个代表内容 | 每个可测入口都排一步 |

定义在 `server/blindTest.js`（`BLIND_TEST_DEPTHS`），前端下拉与后端共用。

### 12.3 实现要点

- **`server/blindTest.js`**（纯逻辑）：档位定义、探索指令生成、执行指令生成、规划 prompt、观察点抽取、规划失败降级。
- **`server/index.js`**：
  - `buildMidsceneBlocks()` 从 `buildMidsceneYaml()` 里抽出来，两种流程共用设备/agent 配置。
  - `runMidscenePhase()`：一次独立的 Midscene 运行（带日志、暂停/终止控制、报告文件回传）。
  - `executeBlindTestPhases()`：探索 → 规划 → 执行 三段编排。
  - `planBlindTest()`：一次模型调用同时产出「内容清单」和「测试步骤」。
  - 产出落在 `run.blindTest = { theme, depth, inventory[], plannedSteps[], planSource, explorationReportUrl }`。
- **每个计划步骤做成独立的 YAML task**（而不是塞进同一个 flow）：
  Midscene 报告里每个 task 对应一个 execution，于是执行结果能**逐条映射回计划步骤**
  （`step.planIndex`），报告里「② 规划步骤」和「③ 执行结果」才是对齐的。
- **前端**：`StepType` 新增 `blindTest`；步骤编辑器里选主题 + 选档位；
  报告页新增「① 探索发现」「② 规划步骤」两段，业务步骤表加「对应计划」列，规划步骤表加「执行情况」列。

### 12.4 踩到的坑（都已修）

1. **`pkill -f` 自杀**（见第 11 轮）→ 改用 `scrcpy[.]Server`。
2. **模型思考吃光 token**：`finish_reason: length` → 规划拿不到 JSON。
   - 给足 `max_tokens`（16384）
   - **答案可能在 `reasoning_content` 而不在 `content`** → 加回退
   - 思考文字里也有花括号 → `extractJsonObject()` 改成括号配对扫描，取**最后一个**能解析的顶层对象
3. **Midscene 没有模型超时上限**（`MIDSCENE_MODEL_TIMEOUT` 无默认值 → 最长挂 10 分钟）。
   → `buildEnvObject()` 统一给四个角色设 `*_MODEL_TIMEOUT = 120s`。
4. **探索会跑偏**：第一版探索跑到了「私信会话 / 九宫格菜单」这类装饰控件。
   → 探索指令里明确「进入**主页**、不要进私信/个人中心」「只点业务入口，不点圆形图标/三横线/九宫格」，
   并要求「结束时必须输出入口清单」。
5. **splice 时匹配错了位置**：批量替换时 `runMidscenePhase` 与 `executeLiveMidsceneRun` 里有同样的
   `const child = spawn(...)` 语句，替换把后者的函数头删掉了 → 报 `executeLiveMidsceneRun is not defined`。
   **教训**：批量文本替换一定要带 assert + 唯一锚点。

### 12.5 实测（真机，中度档）

- 探索阶段：245s / 退出码 0 / 16 个观察点
- 规划阶段：53s，产出 **9 项内容清单 + 6 个测试步骤**
- 执行阶段：按 6 个计划步骤跑完
- 报告三段截图：① 探索发现（9 张卡片）② 规划步骤（表格：测试目标/执行动作/验收点/执行情况）③ 执行结果（应用地图 + 业务步骤表）

内容清单实例（业务可读，来自真实轨迹）：

> 特爱服务号主页 / 文章 / 视频号 / 服务 / 全部 / 专业喂养 / 敏宝知识大全 / 戳穿特殊配方粉喂养的5个误区

### 12.6 回归模式（同主题复用计划）—— 已实现并验证

测试计划按 `主题::档位` 持久化到 `store.blindTestPlans`：

- **首次**跑某主题：探索 → 规划 → 执行，计划自动保存
- **再次**跑同一主题：直接复用计划、**跳过探索阶段** → 路径固定、耗时可比，成为一条标准回归用例
  （实测日志：「复用已有测试计划（特爱服务号::medium）—— 回归模式，跳过探索阶段」）
- 需要重新摸底时，在步骤上置 `forceExplore: true` 即可强制重探

计划→执行的映射实测（中度档，7 个计划步骤）：

```
计划1 → 19 个动作 ✔✔✔✔✔✔✔✔✔✔✔✔✔✔✔✔✔✔✔✔
计划2 →  6 个动作 ✔✔✔✖✔✔
计划3 →  4 个动作 ✔✔✔✔
计划4 →  7 个动作 ✔✔✔✖✔✔✔
计划5 → 15 个动作 ✔✔✔✖✔✔✔✔✔✔✔✔✔✔✔✔✔✔✔
计划6 →  3 个动作 ✔✔✖
计划7 →  4 个动作 ✔✔✔✔
```

### 12.7 性能实测：执行阶段的大头是「模型思考时间」

中度档一轮完整耗时 **1510s**，拆开看：

| 阶段 | 耗时 | 说明 |
| :--- | :--- | :--- |
| ① 探索 | 278.6s | 16 轮动作 × ~17s/轮 |
| ② 规划 | 31s | 一次模型调用 |
| ③ 执行 | 1199s | 7 个计划步骤 × ~170s/步 |

单次模型调用在 MiniMax-M3.1-Flash 上要 **15–90s**（思考量大），而 qwen3-vl-plus 只要 **790ms**。
⇒ **组合模型的价值就在这里**：规划/执行这种「大量短调用」的场景用快模型，
把 MiniMax 留给「归纳 / 翻译 / 出报告」这类一次性长思考任务，能把一轮盲测从 25 分钟压到几分钟。

> 这也是第 11 轮超时问题的根源：代理上游超时 60s < Midscene 模型超时 120s，
> 代理会先断、Midscene 连重试机会都没有。现已配对为 **代理 180s > Midscene 120s**。

### 12.8 还没做

- 档位与主题在 UI 上还有优化空间（目前档位是步骤级选择，主题复用没有 UI 入口）。
- 执行阶段并发（7 个计划步骤目前串行，可并发跑以压缩总时长）。
- Excel / HTML 导出（沿用第 9 轮的结论：数据已齐）。

---

## 11. 2026-12-05 第五轮：慢加载按缺陷上报（阈值 2s）+ 一路挖出的稳定性问题

### 11.1 产品要求

用户确认：**页面加载/刷新速度本身就是被测属性，超过阈值就要作为 bug 上报，不能用固定 sleep 掩盖**。
阈值定为 **2s**（`SLOW_LOAD_THRESHOLD_MS = 2000`，前后端一致）。

### 11.2 实现方式：用「画面变化时间线」实测加载耗时

Midscene 自己不会告诉我们「页面多久才可用」，所以我们**在跑测期间并行记录设备画面变化时间线**：

- `server/scrcpyStream.js`：热池会话每次广播时记录 `{ ts, bytes }`（帧体积 = 画面变化幅度）。
- 跑测前启动**时间线记录器**（`startTimelineRecorder`），会话被设备端回收时自动重建。
- 跑测结束把时间线存进报告记录 `run.deviceTimeline`。
- `server/index.js` 的 `computeSettleMs()`：
  - 画面静止时帧很小（实测中位数 ~2.1KB）、页面重绘时帧明显变大（实测 6–30KB），阈值取 `max(4000, 中位数×1.7)`。
  - 只取「密集段」：动作后 600ms 内出现的第一个显著帧开始、帧间隔 <500ms 的连续显著帧；
    页面渲染完成后转入背景动画（小帧）即停止。
  - 测不到（首个显著帧离动作太远，通常意味着会话中途死了）→ 返回 `null`，**宁可漏报也不误报**。
- 前端：业务步骤的「结果」列在 `settleMs > 2000ms` 时显示红色徽章「页面加载耗时 X.Xs，超过 2s」。

### 11.3 这一轮挖出的 5 个稳定性问题（都是真 bug）

1. **H.264 分帧器只认 4 字节起始码**
   Annex-B 允许 `00 00 01`（3 字节）和 `00 00 00 01`（4 字节）。旧实现只认 4 字节，
   遇到 3 字节会把**整段数据丢掉**（表现为「会话存在、一帧不发」）。已改为两种都支持。
   另外旧实现**永远不会发出缓冲区末尾的 NAL**（要等下一块数据才带出来）。

2. **`pkill -f com.genymobile.scrcpy.Server` 会自杀**
   `pkill -f` 匹配的是**完整命令行**，所以执行 pkill 的那个 shell 自己也在匹配范围内 → 被自己杀掉，
   导致后续 `adb forward` / `app_process` 异常、scrcpy 会话建立不起来。
   已改用经典写法 `pkill -f 'com.genymobile.scrcpy[.]Server'`（方括号让正则匹配不到自己的命令行）。

3. **设备内存耗尽会让 scrcpy server 被 OOM 杀掉**
   实测连续跑测后手机 `MemAvailable` 只剩 934MB、swap 占了 6.6GB，
   此时设备端 `app_process` 直接 **"Aborted"**（session 连上了但一帧不发）。
   已在 `prepareDeviceForRun()` 里加**内存体检**：可用内存 <1.5G 时先回收前台应用再跑。

4. **设备上残留的 scrcpy server 会占住屏幕编码器**
   杀掉 adb shell 不一定会带走设备端的 app_process，实测设备上积累了 **3 组残留**。
   现在每次建会话前都会 `pkill` 清理（注意用上面第 2 条的写法）。

5. **跑测前的清理会顺手杀掉我们自己的热池**
   我们的会话 socket 还连着，但设备端 server 已被杀 → 「会话存在、一帧不发」。
   现在跑测前会 `resetDeviceStreams()` 重建会话 + 启动带自动重连的时间线记录器。

另外顺手修的：
- **每设备只保留一个 JPEG 转码器**：之前按视频参数 key 匹配，预热用的
  `960:30:2000000` 和 MJPEG 用的 `960:24:3000000` 不一致 → 转码器被反复销毁重建，预热白做。
- `H.264` 起始码兼容 + `killStaleScrcpyServers` 修正后，`?fast=1` 稳定在 **1–5ms**。

### 11.4 真机复测（本轮）

| 指标 | 修复前 | 修复后 |
| :--- | :--- | :--- |
| `/screenshot?fast=1` | 1366ms / 2.8MB | **1–5ms / 56KB** |
| MJPEG 流 | 0.2–2.3 fps | **10.2 fps / 563 KB/s** |
| 一次盲测总耗时 | 158.9s | **108.6–192s**（视页面冷热） |
| 报告里的加载耗时 | 无 | **0.12s / 0.13s / 0.98s / 1.08s / 1.18s / 1.79s / 1.84s**，测不到显示「—」 |

最新一轮（`rep-1796454096976`）：12 步、11 个画面、0 空白帧、时间线 1355 帧覆盖整轮，
加载耗时全部 <2s（本轮页面已缓存，故未报慢加载）。

### 11.5 还没做完的

- **慢加载的真实样本还没在报告里出现过**：实测的 2.7s 是「首次冷加载」，
  而 AI 连续访问同一服务号时页面是缓存的（0.1–1.8s）。要让 2s 阈值真正生效，
  需要**清缓存/换页面**才能复现冷加载。这块可以做成「冷启动首屏」专项用例。
- Excel 导出、HTML 导出升级（同前）。

---

## 10. 2026-12-05 第四轮：取屏速度瓶颈（已完成，含真机复测）

### 10.1 问题

用户指出「mpeg 和 h264 代码也是你这里控制的，可以先对传输速度检测」。实测发现**取屏是整个平台最大的性能瓶颈**。

### 10.2 实测数据（vivo V2417A，Wi-Fi ADB）

| 路径 | 修复前 | 修复后 |
| :--- | :--- | :--- |
| 裸 `adb exec-out screencap -p` | **1458ms/帧、2.7MB/帧**（0.7fps） | 不变（ADB 固有上限） |
| 平台 `/screenshot` | 1452ms | 不变 |
| 平台 `/screenshot?fast=1`（UI 底图） | **1366ms、2.8MB** | **1–4ms、56KB** |
| MJPEG 流（屏幕活动时） | **0.2–2.3 fps** | **10.5 fps / 574KB/s** |
| H.264 WebSocket（屏幕活动时） | 1 条消息（断流） | **12 消息/s / 89KB/s** |
| **Midscene 动作前取屏** | 1566ms | **378ms** |
| **Midscene 动作后快照** | **1540ms** | **80ms** |
| 一次盲测总耗时 | 158.9s | **128.6s** |

### 10.3 根因与修复

**根因 1：Midscene 的 scrcpy 截图通道被写死关闭**

`@midscene/android` 里 `DEFAULT_SCRCPY_CONFIG = { enabled: false, ... }`，
于是 CLI/YAML 跑 Android 任务时每张截图都走 `adb exec-out screencap`（1.4s/帧、2.7MB/帧）。

- 新增 `deploy/patch-midscene-scrcpy.js`（幂等）：把它改成 `enabled: true`。
- **注意**：CLI 实际加载的是 **ESM 产物 `dist/es/430.mjs`**（`await import("@midscene/android")`），
  只改 CJS 的 `dist/lib/*.js` **不生效**。补丁脚本会扫描 `dist/` 下所有产物。
- `deploy/update.sh` 第 4.5 步在每次更新后自动重新应用（@midscene 升级后补丁会失效）。

**根因 2：scrcpy jar 路径冲突**

Midscene(`@yume-chan/scrcpy`) 与我们热池都用 `/data/local/tmp/scrcpy-server.jar`，版本还不同
（它 v3.3.3 / 我们 v3.1）→ 两边互相覆盖 jar，一方的 scrcpy 起不来。
→ 我们改用 `/data/local/tmp/autoqa-scrcpy-server.jar`（`server/scrcpyStream.js`）。

**根因 3：热池会话会被后来的订阅者销毁**

`subscribeScrcpyH264` 的快速路径条件不满足时（会话未 ready / 还没有 IDR / 参数不同），
会 `cleanup()` 掉已有会话 → 同设备上的其它订阅者（例如常驻转码器）**直接断流**，
表现为「截图缓存还能用（还在），但实时流一帧都不出」。
→ 改为：**同设备只保留一个 scrcpy 会话，后来者一律挂到已有会话**（`server/scrcpyStream.js`）。

**根因 4：没有常驻的 JPEG 转码器**

`/screenshot?fast=1` 只在「有人开着 MJPEG 流」时才有缓存，否则退化成 1.4s 的 ADB 截图。
→ 新增**每设备常驻的 H.264 → JPEG 转码器**（`server/scrcpyStream.js`）：
`/screenshot?fast=1` 与所有 MJPEG 客户端共用它；设备在线时自动预热（`/api/devices` + 45s 心跳）。
MJPEG 流也从「每客户端各起一个 ffmpeg」改为复用同一个转码器。

**附带修掉的稳定性问题**

- `server/index.js`：`EADDRINUSE` 改为**致命退出**。原来被 `uncaughtException` 吞掉，
  进程假活、反复重启时越积越多（实测积累过 **18 个僵尸实例**互相抢端口）。
- `start.sh` 重写：进程组独立（`setsid`）、`--daemon` 先停旧实例、
  用 `ps + comm` 精确匹配 node 进程（`pgrep -f` 会误杀命令行里含同样字符串的 shell）。
- `server/midsceneEnv.js`：Midscene 环境变量构造抽成共享模块，与本地 A/B 测试同源。

### 10.4 真机复测（同一盲测计划 `特爱测试1205`）

- 报告：`autoqa-rep-1796451050389-2026-12-05_06-10-53-add6447d.html`，状态 **passed**，耗时 **128.6s**（上次 158.9s）。
- **空白/半渲染帧：0**（上次 3 个）。所有帧 217–337KB，灰度 std 全部 ≥ 44。
- AI **不再误判「页面加载失败」**（上次因此丢掉了「工具百宝箱」一步）。
- 真实执行路径（逐帧核对 contact sheet）：
  微信桌面 → 服务号入口 → 服务号主页 → 文章《敏宝喂养的三大"弯路"千万别再走！》→ 返回 →
  文章《敏宝冬季喂养与提升自护力攻略》→ 返回。**每一步的截图都与其文案对应**。
- 仍有 **2 步未执行**（Step 04 点「文章」tab、Step 07 点「服务」tab）：
  Locate 失败原因明确 —— *"there is no horizontal category bar with a tab labeled '文章' visible"*，
  是**模型幻觉了不存在的 UI 元素**（文章里的「丁香妈妈」是广告 banner，被当成了页面元素）。
  这是 AI 能力边界，**不是帧/平台问题**，报告里如实标为「未执行」。

### 10.5 回归脚本

`.review/` 下（已 gitignore）：

| 脚本 | 用途 |
| :--- | :--- |
| `bench.cjs` | 四条取屏路径的耗时/体积/帧率基准 |
| `bench-active.cjs` | 屏幕**活动时**的真实帧率（静止画面下 scrcpy 本来就少发帧） |
| `ab-scrcpy.cjs` / `ab-timing.cjs` | Midscene 取屏路径 A/B（走 / 不走 scrcpy），从报告 `task.timing` 取每次取屏耗时 |
| `frames.cjs` / `sheet.mjs` | 抽取全部截图 + 生成标注 contact sheet（人工核对画面） |
| `loadtime.cjs` | 量化每次跳转的「动作后首帧是否空白、持续多久」 |
| `verify-pairing.cjs` | 校验地图选中的每一帧都不是空白、步骤映射自洽 |
| `review2.mjs` / `organize.mjs` / `check-preview.mjs` | 浏览器端回归（缩放/全屏/整理持久化/实时预览播放） |

---

## 8. 2026-12-05 第二轮：P0 报告产品化（已完成）

### 8.1 运行环境变更（重要）

原仓库目录 `/home/opencode/.gemini/antigravity/scratch/miniapp-auto-qa` 在本轮 Agent 的沙箱中**只读**。原因是 OpenCode 沙箱启用了 **Landlock**，只允许写入以下路径：

```text
/home/opencode/oc-team-platform/data/sandboxes/usr_2e50b5b2b122   # 本沙箱
/home/opencode/oc-team-platform/data/sandboxes/_shared/ws_8bfc510bb0a4
/tmp
/dev
```

因此本轮工作在可写副本中完成，并且**用户已确认后续就以沙箱目录为准**：

| 项目 | 路径 |
| :--- | :--- |
| **当前唯一的正式工作目录（3080 服务运行在此）** | `/home/opencode/oc-team-platform/data/sandboxes/usr_2e50b5b2b122/workspace/mobile auto qa` |
| 原仓库（只读，仅作为历史参考） | `/home/opencode/.gemini/antigravity/scratch/miniapp-auto-qa` |

沙箱副本的做法（**已完全自包含，不依赖原仓库**）：
- `node_modules` / `client/node_modules` / `.runtime/node22` / `.runtime/midscene/node_modules` / `.runtime/scrcpy-server-*` 全部用 `rsync` / `cp` **实体复制**，没有任何指向沙箱外的软链（已用 `find -type l` 校验）。
- `.runtime/midscene/midscene_run/` 是沙箱内真实可写目录（Midscene 需要往 `report/` 写报告），历史 19 份报告已全量复制。
- `data/store.json` 是完整副本（26 份报告、模型配置、设备配置），并已新增 `reportSemantics`。
- 副本 `git remote` 与原仓库同一个 GitHub 仓库，提交历史连续，本轮提交已推送 `origin/main`（`53e8a8e`）。

> ⚠️ **原仓库目录是上一轮代码**。若还要在原目录运行，先 `git pull` 再启动；两个目录同时监听 3080 会冲突。

### 8.1.1 沙箱内服务运维（新增 `start.sh`）

```bash
cd "/home/opencode/oc-team-platform/data/sandboxes/usr_2e50b5b2b122/workspace/mobile auto qa"

./start.sh --daemon    # 后台常驻（自动拉起崩溃的 node 进程）
./start.sh --status    # 健康检查 + 进程 + 日志尾部
./start.sh --stop      # 停止
./start.sh             # 前台守护循环
```

- 守护循环把 `node server/index.js` 跑在 `while true` 里，进程崩溃后 3 秒自动重启；已实测 `kill -9` 后 3 秒恢复。
- 日志：`/tmp/autoqa-3080.log`（含 `[supervisor]` 启动/重启记录）。
- 服务进程 `setsid` 脱离会话（PPID=1），**OpenCode 会话结束不影响服务**。
- 沙箱目录本身是长期存活的（`sandboxes/` 下有 9 个历史沙箱，最早 2025-11-21），不是临时容器。

### 8.2 本轮核心改动

**服务端 `server/index.js`**
1. `readMidsceneFlow()`：解析 Midscene 官方 HTML 时，**不再丢弃 `Planning` 节点携带的信息**。
   - 旧实现把 `Planning` 任务整个 `continue` 掉，导致每一步的动作文案都退化成同一句任务提示（`Act - 自主探索特爱服务号的主要功能…`）。
   - 新实现：`Planning` 任务不生成独立节点（技术信息不暴露），但把它的 `output.actions[0].param.locate.description`（真实点击的目标元素，如 `“敏宝知识大全” item in the dropdown menu under “专业喂养”`）与 `output.actions[0].type`（`Tap` / `Swipe` / `Input`）记录下来，**绑定给紧随其后的真实执行节点**。
   - 这是本轮效果提升最大的一处：业务步骤从 11 条同质文案变成 11 条可区分的真实动作。
2. 新增 `buildBusinessSteps(nodes)`：把「画面 / 动作」原始轨迹合并成**业务步骤**。
   - 连续多个动作若没有产生新画面 → 合并为同一个业务步骤（连续上滑、滑动 + 观察天然合并）。
   - 因此 **Step 编号 ↔ 业务动作严格 1:1**，不再出现「多个动作指向同一画面」的情况。
3. 新增 `loadReportSemantics()` / `saveReportSemantics()`：整理结果持久化到 `data/store.json` 的 `reportSemantics[报告文件名]`，并同步写入报告记录的 `businessSteps` 字段（供后续 Excel / HTML 导出使用）。
   - 替换掉原先的**进程内存 `Map` 缓存**（服务重启即丢）。
4. `GET /api/midscene-reports/:filename/flow` 返回值重构为 `{ filename, screens[], steps[], hasSemantics, semanticsUpdatedAt }`。
5. `POST /api/midscene-reports/:filename/semantics`：
   - 默认命中已持久化结果直接返回（幂等）；`?force=1` 或请求体 `{ force: true }` 触发重新整理。
   - 批量整理的输入从「原始动作」升级为「已合并的业务步骤」。
   - 未配置模型时返回 `400 { error: '尚未配置模型，无法整理业务动作' }`（原来静默返回空数组，页面上看不出失败原因）。
   - 提示词明确要求：隐藏 `Planning` / `Locate` / `Action Space` / 坐标 / 模型 / 重试 / 截图；滑动滚动改写为「继续浏览页面内容」「浏览到底部」。

**前端**
- `client/src/types.ts`：新增 `ReportFlowScreen` / `ReportFlowStep`，重写 `ReportFlow`。
- `client/src/api.ts`：`getReportSemantics(filename, force)`。
- `client/src/components/ReportsPage.tsx`：**应用地图整体重写**
  - 蛇形网格布局（每行 6 个手机画面，奇数行从右往左），保证换行处的连线仍是**竖直直线**，全程无曲线、无长文本。
  - 卡片内容：画面编号（`画面 N`）+ 手机截图 + **一句业务动作说明**（取整理后的业务标题）。
  - 连线只显示 `Step 01`、`Step 02`… 与业务动作一一对应，带方向箭头。
  - 画布支持：鼠标拖拽平移、滚轮缩放（非 passive，`preventDefault` 生效）、`+` / `−` / `适配`、缩放百分比指示。
  - **全屏**：使用浏览器原生 Fullscreen API，全屏元素包含工具栏，全屏内有「退出全屏」按钮。
  - KPI 卡片改为真实执行数据（测试结果 / 实际画面 / 业务步骤 / 总耗时），不再显示「步骤 1/1」这种提示步骤口径。
  - 新增「业务步骤」表格：步骤编号、业务动作、画面流转、结果、耗时。
  - 新增「选中画面」详情：画面大图 + 该画面的业务动作 + 相关步骤 + 上一个 / 下一个。
  - 失败报告在地图上方展示失败原因。
  - 「结构化明细」优先展示业务步骤明细，原始提示步骤 / 模型路由 / 运行日志收进默认折叠的「技术明细」。
  - 移除所有面向业务读者的技术文案（`SCREEN N`、`AI 执行动作`、坐标、模型名等）。

### 8.3 实测记录（本轮真实浏览器验证）

环境：`playwright-core` + 本机 Chromium（`/home/opencode/.cache/ms-playwright/chromium-1228`）驱动真实页面，脚本见 `.review/`。

对 `特爱测试1205`（`rep-1796439819596`，`passed`，158.87s）实测：
- 解析结果：**12 个画面 / 11 个业务步骤**，Step 标签 `Step 01`…`Step 11` 与业务动作 1:1。
- 整理结果（模型：默认规划模型 MiniMax-M3.1-Flash，耗时约 12s）：
  `进入专业喂养页面` / `点击敏宝知识大全` / `返回上一级页面` / `再次进入专业喂养` / `点击追长知识大全` / `返回上一级页面` / `第三次进入专业喂养` / `点击专家课堂` / `切换到工具百宝箱` / `切换至生长标签页` / `关闭特爱直播间`。
- 持久化：整理后 `store.json` 写入 `reportSemantics`；**重启服务后** `/flow` 仍返回 `hasSemantics: true`；浏览器刷新后业务文案仍在。
- 交互：滚轮缩放 90% → 102% → `适配` 回 90%；原生全屏进入成功、`退出全屏` 按钮可见、退出后 `document.fullscreenElement` 为 `null`；浏览器控制台**零报错**。
- 对失败报告 `rep-1796439485785` 实测：整理前画面下方显示「待整理业务说明」（页面打开时**不会**自动调模型），点击「整理业务动作」后生成 `进入专业喂养页面` / `点击敏宝知识大全` / `继续浏览页面内容` / `点击返回按钮`，刷新后依然保留。

### 8.4 下一轮建议

1. **Excel 导出**：`.xlsx`（步骤编号、业务动作、画面、结果、耗时、设备、失败原因），基于 `report.businessSteps`。
2. **HTML 导出升级**：导出应用地图 + 业务步骤摘要版 HTML，而不是现在的原始表格布局。
3. **批量执行 / 定时任务**：按项目分组一键批量顺序执行多个套件。
4. **iOS 实机跑通一条完整 Midscene 用例**，验证报告回放。
5. **合并回原仓库**：恢复原仓库写权限后 `git apply` 本轮补丁，或直接在副本提交并推送。

### 8.5 当前 3080 服务

```bash
# 常驻服务（沙箱内，自带崩溃自动拉起）
cd "/home/opencode/oc-team-platform/data/sandboxes/usr_2e50b5b2b122/workspace/mobile auto qa"
./start.sh --daemon
./start.sh --status     # 健康检查 / 进程 / 日志
```

访问地址：`http://192.168.3.220:3080`（`127.0.0.1:3080` 等价）。

---

# 第 13 轮 · iPhone 无线连接接入平台（2026-12-05）

## 13.1 做了什么

把**用户已验证的** `wda-remote-min` 方案接进平台，iPhone 现在不用插 USB、不用 Mac
就能接入平台跑盲测、出报告。

方案本身（`vendor/wda-remote-min/`）保持原样，平台只是**编排**它：

```
平台 → sudo bash wifi.sh → 建内核 TUN → 通过隧道起 WDA runner → 拿到 WDA 地址
     → 注册成 ios:// 设备 → 复用现有全部 iOS 链路（投屏 / 点击 / 截图 / Midscene）
```

## 13.2 关键结论（踩过的坑）

### ① iOS 的 WDA 只绑设备回环 —— 隧道是唯一通路

Wi-Fi 直连 8100 会被丢 SYN（实测 `ConnectionRefused`）。所以「无线连接」不是平台绕圈子，
是 iOS 的硬性限制。

### ② 隧道地址是 IPv6，而平台写死了 `family: 4`

这是接进去的第一个真障碍。`server/iosWda.js` 的 `wdaRequest` 原来 `family: 4`，
隧道给的 `fdXX::1` 是 IPv6 → 连不上。改成按地址自适应（IPv6 用 `family: 6`）。
MJPEG 流那处同样要改，否则投屏是黑的。

### ③ Midscene YAML 的 `ios.wdaHost` 必须带方括号

Midscene 内部按 `http://${wdaHost}:${wdaPort}` 拼 URL，IPv6 字面量不加方括号会直接抛
**`Invalid URL`**，任务 0.5 秒就挂。平台用 `iosWda.toUrlHost()` 统一处理：

```yaml
ios:
  wdaHost: "[fd00::1]"
  wdaPort: 8100
```

### ④ `ios://` 序列号解析要区分 IPv4 和 IPv6

`ios://fd55:c043:dbc0::2`（无括号）会被误切成 host/port。
判定规则：**尾段是纯数字且 ≤5 位 → 是端口**；否则整串都是 host。

### ⑤ 只有建内核 TUN 需要 root

`wifi.sh` 里只有 `tun-wifi.py` 建 utun 这一步要 root，其余普通用户权限。
平台自动判断当前是否 root：是 root 直接跑，否则 `sudo` 提权；都失败时给明确提示
而不是静默卡在「连接中」。

### ⑥ 沙箱里无法端到端验证内核隧道

沙箱设了 `no new privileges`，`sudo` 提不了权（`sudo: The "no new privileges" flag is set`）。
这是**沙箱限制，不是方案问题** —— 用户方案本身已验证。
改用「模拟 WDA 的 IPv6 服务」验证平台侧逻辑（客户端链路、Midscene 链路、UI 链路），
内核隧道那段留给有 root 的环境。

## 13.3 验证结果

| 项 | 结果 |
| :--- | :--- |
| 环境自检 API | ✅ 配对记录 + pymobiledevice3 均就位 |
| mDNS 扫描 | ✅ 扫到真实 iPhone `192.168.3.40` |
| IPv6 客户端链路 | ✅ 设备信息 / 截图 / 点击全通 |
| Midscene `ios:` target | ✅ 端到端跑通（截图 → 模型定位 → 动作） |
| 平台 YAML 生成 | ✅ `wdaHost: "[fd00::1]"` |
| Android 侧回归 | ✅ YAML 与设备列表均无变化 |
| UI | ✅ 向导（自检/扫描/进度）+ 设备页会话管理 |

## 13.4 新增文件

| 文件 | 作用 |
| :--- | :--- |
| `server/iosWireless.js` | 无线连接管理器：托管隧道、解析地址、连接生命周期 |
| `docs/IPHONE-WIRELESS.md` | 平台侧使用与排查文档 |
| `vendor/wda-remote-min/` | 用户提供的已验证方案（`pair-record/` 已 gitignore） |

## 13.5 新增 API

| 方法 | 路径 |
| :--- | :--- |
| `GET` | `/api/ios/wireless/preflight` |
| `GET` | `/api/ios/wireless/scan` |
| `POST` | `/api/ios/wireless/connect` |
| `GET` | `/api/ios/wireless/status/:id` |
| `GET` | `/api/ios/wireless/connections` |
| `POST` | `/api/ios/wireless/disconnect/:id` |

## 13.6 下一轮建议

1. **在有 root 的环境跑一次真机 iPhone 盲测**，验证报告回放（iOS 画面尺寸/坐标与
   Android 不同，报告的应用地图布局可能要针对 iPhone 调一版）。
2. **iOS 端加载耗时**：WDA 的截图频率比 scrcpy 低，加载性能测量的阈值（2s）
   可能要按 iOS 重新标定。
3. **iPhone 掉线**：iPhone 息屏会关无线连接 —— 需要在隧道里做保活或明确提示保持解锁。
