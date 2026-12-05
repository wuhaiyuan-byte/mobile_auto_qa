# WDA 重签 SOP（每 7 天一次，照着做）

> 免费 Apple ID 签的 WDA 有效期 **7 天**。到期后 WDA 启动即退，
> 日志里是 `CodeSignatureInvalid` / `UntrustedDeveloper`。
> 这份文档 + `resign-wda.py` 就是为了**每次照着做一遍不踩坑**。

---

## 0 · 先确认三个认知（省时间的关键）

| | |
|---|---|
| ✅ **配对记录不用重导** | 配对记录在 lockdown 层，和 WDA 签名无关。换证书、换 bundle id 都不影响它 |
| ✅ **只做一次的事不用重做** | 开发者模式、关自动锁屏、开 `EnableWifiConnections`、信任描述文件（同一证书时） |
| ⚠️ **换证书才要重新信任** | 换了签名证书 → 设备上要重新信任；沿用同一证书则不用 |

---

## 1 · 准备材料

| 材料 | 从哪来 | 备注 |
|---|---|---|
| `.p12` 证书 + 密码 | 钥匙串导出：我的证书 → 右键 → 导出 Personal Information Exchange | 或 `.cer` + `.key`（Apple 开发者门户下载） |
| `.mobileprovision` 描述文件 | Xcode 自动生成，或从 Apple 开发者门户下载 | **里面的 bundle id 要和你的目标一致** |
| WDA 预编译包 | `appium driver run xcuitest download-wda -- --platform=ios --kind=real --outdir=wda` | 版本随 appium 驱动而定，见下 |

**WDA 版本对应表**（`download-wda` 下载失败时查这个）：

| WDA 版本 | 仓库 | release tag |
|---|---|---|
| ≥ 16.16.0 | `appium/appium-ios` releases | `appium-webdriveragent@<version>` |
| < 16.16.0 | `appium/WebDriverAgent` releases | `v<version>` |

**工具**（二选一）：

```bash
# 方案 A：zsign（静态二进制，macOS/Linux 都行）
brew install zsign              # macOS
# 或 https://github.com/zhlyh/zsign/releases 下载

# 方案 B：appium 自带的 resigner（需要 npm）
npm i -g appium && appium driver install xcuitest
```

---

## 1.5 · 关于「内嵌 XCTest framework」的真实情况

先搞清楚这个，避免误删：

| 包来源 | app/Frameworks | PlugIns/*.xctest/Frameworks | 要处理吗 |
|---|---|---|---|
| **预编译/重签的真机包**（appium 官方 `download-wda`） | 不存在 | 只有 `WebDriverAgentLib.framework` | **不用管**，出厂就是干净的 |
| **自己 `xcodebuild build-for-testing` 出的包** | **有 `XCTest.framework`** 等 | 可能有 `libXCTestSwiftSupport.dylib` | 要删（见下） |

**为什么要删**：`xcodebuild` 会把 Apple 的 XCTest framework 塞进包里。而 iOS 17+ 上
XCTest 应该用**设备 DDI 里那份**（`/System/Developer/Library/Frameworks`）。
启动 runner 时 pymobiledevice3 设的 `DYLD_FRAMEWORK_PATH` 把 **app 自己的 Frameworks 排在设备那份前面**，
于是内嵌的旧版 XCTest 抢先被加载，版本对不上时 dyld 失败 → **runner 在起 HTTP 服务之前就退出**
（表现：进程秒退、8100 不监听）。

**别误删** `WebDriverAgentLib.framework` —— 那是 WDA 自己的库，**必需的**。

判断方法：

```bash
ls WebDriverAgentRunner-Runner.app/Frameworks/          # 有 XCTest.framework 就要处理
ls WebDriverAgentRunner-Runner.app/PlugIns/*.xctest/Frameworks/
```

`resign-wda.py` 会**只删 Apple 的 XCTest**（`XCTest.framework` / `libXCTestSwiftSupport.dylib` /
`XCUIAutomation.framework` / `XCTestCore.framework`），两个位置都查，`WebDriverAgentLib.framework` 一律保留。

> 我们今天实测的设备上的 WDA 包 **本来就没有内嵌 XCTest**（app 顶层没有 Frameworks 目录），
> 所以这条对预编译包是**空操作**。

---

## 2 · 一条命令完成重签

```bash
# 方案 A：zsign
python3 resign-wda.py \
    --app ./wda/WebDriverAgentRunner-Runner.app \
    --bundle-id com.yourcompany.wda.runner \
    --p12 sign.p12 --password '你的密码' \
    --profile profile.mobileprovision

# 方案 B：resigner
python3 resign-wda.py \
    --app ./wda/WebDriverAgentRunner-Runner.app \
    --bundle-id com.yourcompany.wda.runner \
    --cert certificate.cer --key private.key \
    --profile profile.mobileprovision
```

脚本做四件事，每步都有输出和校验：

```
[1/4] 改 bundle id
  Info.plist: com.facebook.WebDriverAgentRunner  ->  com.yourcompany.wda.runner
  Info.plist: com.facebook.WebDriverAgentRunner.xctrunner  ->  com.yourcompany.wda.runner
[2/4] 删除内嵌 Apple XCTest
  已删除内嵌 Apple XCTest: Frameworks/XCTest.framework
  （预编译包这里是「没有内嵌的 Apple XCTest（包本来就是干净的）」）
[3/4] 签名
[4/4] 校验
  bundle id = com.yourcompany.wda.runner  ✅
  无内嵌 XC framework  ✅
```

> **`--bundle-id` 只填主 id**（`com.yourcompany.wda.runner`），脚本会自动把
> `.xctest` 插件那处改成 `<主id>` —— 但**两处必须都改**，只改一处会签名失败或运行异常。

---

## 3 · 装到设备

```bash
xcrun devicectl device install app --device <UDID> ./wda/WebDriverAgentRunner-Runner.app
```

**换了证书** → 设备上重新信任：

设置 → 通用 → VPN 与设备管理 → 你的开发者账号 → **信任**

**沿用同一证书** → 跳过这步。

> 同一 bundle id 会直接覆盖旧的；换了 bundle id 则两个并存，旧的可以不管。

---

## 4 · 验收

```bash
# 签名信息
appium driver run xcuitest sign-wda -- \
    --wda-path=./wda/WebDriverAgentRunner-Runner.app --inspect
# 或
codesign -dv ./wda/WebDriverAgentRunner-Runner.app

# 装完在设备上确认
xcrun devicectl device info apps --device <UDID> | grep -i -E "webdriver|wda"

# 起来了吗
sudo bash wifi.sh          # Linux 主机上
./wda-http.py status       # 期望 "ready": true
```

---

## 坑位清单（脚本已经帮你挡掉的）

| # | 坑 | 后果 | 现在怎么办 |
|---|---|---|---|
| 1 | bundle id 只改了 `.app` 没改 `.xctest` | 签名对不上 / 运行异常 | 脚本两处都改 |
| 2 | 忘了删内嵌的 Apple XCTest（只在 xcodebuild 出的包里） | runner 起来就退，8100 不监听 | 脚本自动删（预编译包本来就没有，空操作） |
| 2b | 误删 `WebDriverAgentLib.framework` | WDA 起不来 | 脚本只删 Apple XCTest，这个一律保留 |
| 3 | 描述文件的 bundle id 和目标不一致 | `Provisioning profile doesn't include` | 描述文件按目标 bundle id 生成 |
| 4 | 换了证书没重新信任 | `UntrustedDeveloper` | 第 3 步重新信任 |
| 5 | 免费账号过期 | `CodeSignatureInvalid` | 每 7 天做一遍本文档 |
| 6 | `download-wda` 下载失败 | 拿不到包 | 查版本对应表，或从源码 `xcodebuild build-for-testing` 出一份 |
| 7 | 误以为要重新导配对记录 | 白折腾 | 不用，签名和配对无关 |
| 8 | 设备锁屏 | 隧道建不起来 | 关自动锁屏 |
| 9 | DDI 没挂 | WDA 起不来 | `pymobiledevice3 mounter auto-mount` |
| 10 | 改完 bundle id 忘了改启动命令 | `Failed to launch` | 启动要用 `<bundle-id>.xctrunner` |

---

## 从源码出一份包（不想用预编译时）

```bash
git clone https://github.com/appium/appium-ios.git
cd appium-ios/packages/webdriveragent
xcodebuild build-for-testing \
  -project WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination 'id=<UDID>' \
  -derivedDataPath /tmp/wda-dd \
  -allowProvisioningUpdates
# 产物: /tmp/wda-dd/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app
```

然后照第 2 步用 `resign-wda.py` 处理（**xcodebuild 出的包带内嵌 Apple XCTest，脚本会删掉**）。

---

## 快捷检查清单

重签完，确认这 5 条：

- [ ] `resign-wda.py` 输出里 `bundle id = ...  ✅`
- [ ] 输出里 `无内嵌 Apple XCTest  ✅`
- [ ] `xcrun devicectl device info apps` 能查到新的 bundle id
- [ ] （换了证书）设备上已重新信任
- [ ] `./wda-http.py status` → `"ready": true`
