# AutoQA Studio — 小程序视觉自动化测试工程平台

黑白灰极简风格的微信小程序黑盒视觉自动化测试平台，整合 **ADB（USB 直连 / Wi-Fi 无线调试）**、**Midscene 双模型路由（如 MiniMax M3.1 Flash 读图 + Qwen3-VL 点击）**、**自然语言用例编排** 与 **HTML / Markdown / JSON 报告导出**。

## 快速启动

```bash
# 1. 安装依赖（根目录与前端）
npm run install:all

# 2. 构建前端
npm run build

# 3. 启动一体化服务（默认监听 http://localhost:3080）
npm start
```

开发模式可分别运行 `npm run dev:server`（端口 3080）与 `npm run dev:client`（端口 5173）。

## 核心模块

1. **工作台概览**：KPI 指标、4 步端到端落地向导、最近执行记录。
2. **设备连通中心**：支持 USB 直连扫描、一键 `adb tcpip 5555` 转无线、Wi-Fi 固定端口连接、Android 11+ 无线配对、实时截屏与点击画面坐标下发；未连接真机时自带离线演示机。
3. **双模型路由配置**：支持 `DEFAULT/PLANNING`、`INSIGHT`（读图与断言）、`LOCATE`（点击定位）三角色独立配置，内置预设、连通性测试与 `.env` 一键导出。
4. **用例编排与执行台**：可视化步骤编辑器（`ai` / `aiAssert` / `aiQuery` / `runAdbShell`）+ 标准 Midscene YAML 实时同步 + 实时日志监视器。
5. **测试报告与导出中心**：查看步骤耗时、Token 估算与日志，一键导出独立 HTML、飞书友好 Markdown、JSON 或打印 PDF。
