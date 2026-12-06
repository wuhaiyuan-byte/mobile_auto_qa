# 模型测速与提速手段

> 实测于 2026-12-06，平台网关 `ai-api.millionslab.com:11443`，
> 真实手机截图（1080×2400，1.8MB PNG）作为视觉输入。

---

## 一、网关上可用的模型

`GET /v1/models` 返回 **4 个**：

| 模型 | 视觉定位耗时 | tokens | 能不能做定位 |
|---|---|---|---|
| **qwen3-vl-plus** | 5377ms | 2716 | ✅ 当前在用 |
| kimi-k3 | 6592ms | 4822 | ✅ 更慢 |
| deepseek-flash | 1953ms | 1204 | ❌ **纯文本，无视觉** |
| qwen3.8-max | 120s 超时 | — | ❌ 太慢 |

### deepseek-flash 快 1.85 倍，但**不能做定位**

实测问「底部导航栏第 2 个图标是什么 / 状态栏时间 / 顶部标题」：

```
qwen3-vl-plus  →  逛 / 17:05 / 追觅高速吹风机     ← 全对
deepseek-flash →  (空) / (空) / (空)              ← 无视图片
```

DeepSeek 是纯文本模型，给它图片它就**装没看见** —— 用它定位会全盘错。
Midscene 的 planning 在 deepThink 模式下**也要看截图**，
所以三个角色（PLANNING / INSIGHT / LOCATE）**都需要视觉** → 这个网关上没有更快的选择。

---

## 二、真正的杠杆：送进模型的截图大小

Midscene 默认 `scrcpyConfig.maxSize = 0`（**不缩放**），
即模型收到的是设备原始分辨率（1080×2400）的 PNG。

实测（同一提示词，各跑 3 次取平均，qwen3-vl-plus）：

| 图片 | 大小 | 延迟 | tokens |
|---|---|---|---|
| 原始 PNG 1080px | 1787KB | 1703ms | 2512 |
| PNG 1080px | 2026KB | 2206ms | 2587 |
| JPEG 1080px | 235KB | 1558ms | 2587 |
| **JPEG 540px** | 193KB | **668ms** | **683** |

**视觉 token 数与图片面积成正比** → 宽高减半 = token 少 4 倍 = 模型快 2.3 倍。

Midscene 原生支持 `screenshotShrinkFactor`（>= 1）：
```js
shotSize = { width: original.width / shrinkFactor, height: original.height / shrinkFactor }
resizeBase64ImageToJpeg(..., { jpegQuality: 90 })
```
它走 `initArgs` → **YAML 的 `android:` / `ios:` block**，纯配置改动。

平台实现：`modelConfig.options.screenshotShrinkFactor`
（前端「双模型路由配置 → 运行参数 → 送进模型的截图缩放」）

---

## 三、⚠️ 缩放的代价：定位精度

**同一个 7 步计划**（vivo，京东）：

| shrinkFactor | 执行阶段 | 结果 |
|---|---|---|
| **1**（默认） | 705.9s | **7/7 全过** |
| **2** | 187.4s | **0/1** —— 第 1 步就失败 |
| 1（5 步计划） | 550.5s | 5/5 全过 |
| 2（5 步计划） | 235.8s | 5/5 全过 |
| 3（5 步计划） | 193.5s | 5/5 全过 |

失败的那一步是「**通过搜索进入京东**」—— 需要定位**搜索框**（小控件），
小图上找不到。5 步计划全是大元素（底部图标、标题文字），缩到 3× 都没问题。

**结论**：
- 默认 **1×**（安全，行为不变）
- **2×/3× 适合「快速冒烟」**（步骤以大元素为主）
- 精细验证 / 含小控件交互的场景保持 1×

---

## 四、其他提速手段（已实施）

| 手段 | 收益 |
|---|---|
| **计划缓存**（同主题+档位复用，跳过探索+规划） | 省 325 秒 |
| **探索失败即中止** | 失败时省 ~1000 秒 |
| **执行阶段 `--continue-on-error`** | 一步卡死不再废掉整份计划 |
| **执行阶段 planning 轮次跟档位走** | 卡住的步早点放弃 |
| **iOS WDA 请求超时 30s→10s**（本地代理） | 每次超时少等 20 秒 |

---

## 五、还没做的（潜在收益）

- **自适应缩放**：先小图定位，失败再退大图重试 —— 需要改 Midscene，暂不可行
- **按步骤类型选模型**：纯文本步骤用 deepseek-flash，视觉步骤用 qwen3-vl-plus
  —— Midscene 目前按 role 分模型，但 planning 也要看图，无法细分
- **换网关**：如果能拿到百炼的 `qwen3-vl-flash` 权限（实测当前 key 报
  `403 This token has no access to model qwen3-vl-flash`），视觉也能快 3 倍
