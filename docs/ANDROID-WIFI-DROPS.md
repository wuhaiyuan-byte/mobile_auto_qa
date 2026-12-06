# Android 无线调试掉线排查纪要

> 现象：vivo（V2417A）跑着跑着就掉线，预览黑屏。
> 本文记录 2026-12 的一次完整排查，结论是**设备侧行为**，平台侧只能缓解。

---

## 一、结论先说

**vivo 这类机型的「无线调试」在熄屏一段时间后会被系统主动关闭。**

这不是平台 bug，也不是 adb 的问题 —— 是手机 ROM 的行为。

关掉之后：

- 该随机端口上 `Connection refused`（服务已不存在）
- 30000-49999 全端口扫描 → **一个开放的都没有**
- mDNS 广播**还在**（avahi 能看到服务名），但那是设备的**缓存记录**，端口已失效
- adb 的 `mdns services` 列表**为空**（设备离线后 adb 不再响应解析）

**唯一解法：在手机上重新开启无线调试**（通常需要先点亮解锁手机）。
手机没解锁 → 平台侧**任何**方式都拿不到画面。

---

## 二、排查过程（供复现参考）

| 步骤 | 命令 | 观察到的 |
|---|---|---|
| 1. 设备是否在 adb 里 | `adb devices -l` | `192.168.3.78:45773  offline` |
| 2. 端口还活着吗 | `adb connect 192.168.3.78:45773` | `Connection refused` |
| 3. 真的关了吗 | 扫 30000-49999 | **无开放端口** |
| 4. mDNS 广播还在吗 | `avahi-browse -rtp _adb-tls-connect._tcp` | 服务名还在（缓存），但 SRV 解析超时 |
| 5. adb 的 mdns 列表 | `adb mdns services` | 空 |
| 6. 屏幕状态 | `dumpsys power \| grep mWakefulness` | `Asleep`（锁屏睡着） |
| 7. 息屏会立刻断吗 | 关屏后每 10s 探活 | **60 秒内没断** → 熄屏不是立刻的杀手 |
| 8. Wi-Fi 会被挂起吗 | `dumpsys wifi \| grep CMD_SET_SUSPEND_OPT_ENABLED` | `screen=off ... 1 1` → **息屏后 Wi-Fi 被挂起** |

**关键推论**：端口号会变（33325 → 41733 → 45773）不是因为「周期性重启」，
而是**每次无线调试被重新开启时手机随机分配一个新端口**。所以「端口在变」是结果，不是原因。

---

## 三、设备侧能做的（平台已自动下发）

| 手段 | 命令 | 在 vivo 上的效果 |
|---|---|---|
| Wi-Fi 息屏不断连 | `settings put global wifi_sleep_policy 2` | ✓ 生效 |
| **息屏不挂起 Wi-Fi** | `settings put global wifi_suspend_optimizations 0` | ✓ 生效（**Android 12+ 关键项**） |
| 关 Doze | `dumpsys deviceidle disable` | ✓ 生效 |
| 屏幕不自动熄灭 | `settings put system screen_off_timeout 2147483647` | ✗ **被 ROM 钳到 1800000（30 分钟）** |
| 充电时保持常亮 | `svc power stayon true` | ✗ **需充电，测试机通常没插电** |
| 保持连接时长 | `settings put global adb_allowed_connection_time 9999` | ✗ **写保护，读回仍是 0** |
| **定期唤醒屏幕** | `input keyevent 224` | ✓ **有效** —— 见下 |

### 为什么「定期唤醒」是关键

前 5 项里最有效的两项被 ROM 挡住了，只剩唤醒这条路：

- `input keyevent 224`（KEYCODE_WAKEUP）会**重置系统的 user-activity 计时器**
- 只要每轮心跳都发一次，屏幕就不会进入休眠
- 屏幕不熄 → 系统不回收无线调试 → 连接活着

平台里对应 `server/adb.js` 的 `keepScreenAwake()`：
**只在屏幕已经是 `Asleep` 时才发**（不打扰用户），心跳周期 45 秒。

---

## 四、平台侧的三层兜底

### 1. 取画面时用**实时端点**，不用记下来的地址

`server/index.js` 的 `resolveLiveSerial()`：
优先用 **mDNS 实例名**（`adb-XXX._adb-tls-connect._tcp`）——
它**不含端口**，由 adb 自己解析当前端口，端口变了也不怕。

> ⚠ 关键坑：**不要先查 `listMdnsServices`**。
> 设备离线时 adb 的 mdns 列表是空的，照着列表找永远找不到。
> 正确做法是**直接拿实例名去 `adb connect`**，让 adb 自己去解析。

> ⚠ 另一个坑：adb 的 transport 在设备换端口后会变成「僵尸」——
> `adb connect` 回「already connected」但实际不通。
> 所以要**探活**（`adb -s <mDNS名> shell echo ok`），不通就强制 `disconnect` + 重连。

### 2. 三级降级取流（防止黑屏）

`/api/devices/:serial/stream`（Android 分支）：

```
scrcpy H.264 → JPEG     最快（2-3ms/帧）
adb screenrecord → JPEG   不依赖 scrcpy-server
adb screencap → PNG → 缩放 JPEG   最慢，但只要 adb 通就有画面
```

前一级失败自动退到下一级，**不再出现「流开着但一帧没有」的黑屏**。
（scrcpy 的 `onError` 必须真的往上报 —— 原来写的是空函数，错误被丢掉了。）

### 3. 掉线自动重连

心跳循环里对**所有登记过的无线设备**（不再要求开保活）尝试重连：

1. `adb connect <mDNS实例名>` —— 抗端口变化
2. `adb connect <ip>:<port>` —— 端口没变时更快
3. 扫 mDNS 列表拿当前端口再连

重连成功后**要同时更新 store 里的 `serial`**（serial 里就带端口），
否则前端会一直用旧端口请求。

---

## 五、还需要人做什么

设备被系统关掉无线调试后，平台**救不回来**。界面会明确提示：

> 设备当前已离线 —— 部分机型（如 vivo）在熄屏后会由系统关闭无线调试，
> 这时任何工具都连不上。请先点亮并解锁手机，确认「无线调试」开关仍打开，再点重连。

---

## 六、快速自检清单

```bash
ADB=/opt/miniapp-auto-qa/.runtime/platform-tools/adb

# 1. 设备在不在
$ADB devices -l

# 2. 端口还活着吗
$ADB connect 192.168.3.78:<port>

# 3. 是不是彻底关了（扫端口）
python3 -c "
import socket,concurrent.futures
def p(x):
    s=socket.socket(); s.settimeout(.35)
    try: s.connect(('192.168.3.78',x)); return x
    except: return None
    finally: s.close()
print([r for r in concurrent.futures.ThreadPoolExecutor(300).map(p,range(30000,50000)) if r])
"

# 4. 屏幕状态
$ADB -s <serial> shell "dumpsys power | grep -oE 'mWakefulness=[A-Za-z]+'"

# 5. 保活是否生效
$ADB -s <serial> shell "settings get global wifi_suspend_optimizations"   # 应为 0
$ADB -s <serial> shell "settings get global wifi_sleep_policy"            # 应为 2
```
