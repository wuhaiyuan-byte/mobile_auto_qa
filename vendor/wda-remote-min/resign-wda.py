#!/usr/bin/env python3
"""
WDA 重签一站式脚本（跨平台，macOS / Linux 均可）。

做四件事，顺序固定，每步都有校验：
  1. 改 bundle id（app + PlugIns/*.xctest 两处都要改，否则签名和描述文件对不上）
  2. 删除内嵌的 Frameworks/XC*.framework
     （iOS 17+ 上，用 dvt launch 普通进程方式拉起时，不删会让 runner 在起 HTTP 服务前就退出）
  3. 签名（zsign 或 appium 的 resigner）
  4. 校验签名信息

用法:
  # 用 zsign（推荐，只需一个静态二进制）
  python3 resign-wda.py --app ./WebDriverAgentRunner-Runner.app \
      --bundle-id com.yourcompany.wda.runner \
      --p12 sign.p12 --password 'xxx' \
      --profile profile.mobileprovision

  # 用 appium resigner
  python3 resign-wda.py --app ./WebDriverAgentRunner-Runner.app \
      --bundle-id com.yourcompany.wda.runner \
      --cert certificate.cer --key private.key \
      --profile profile.mobileprovision

  # 只改 bundle id + 删 XC framework，先不签（--sign 跳过签名）
  python3 resign-wda.py --app ./WebDriverAgentRunner-Runner.app \
      --bundle-id com.yourcompany.wda.runner --no-sign
"""
import argparse
import os
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path


def info(msg):
    print(f"  {msg}", flush=True)


def fail(msg, code=1):
    print(f"\n❌ {msg}\n", file=sys.stderr)
    raise SystemExit(code)


def set_bundle_id(plist_path: Path, new_id: str) -> bool:
    """改一个 Info.plist 里的 CFBundleIdentifier。返回是否改到了。"""
    with open(plist_path, "rb") as f:
        data = plistlib.load(f)
    old = data.get("CFBundleIdentifier")
    if old == new_id:
        info(f"{plist_path.name}: bundle id 已是 {new_id}")
        return False
    data["CFBundleIdentifier"] = new_id
    with open(plist_path, "wb") as f:
        plistlib.dump(data, f, fmt=plistlib.FMT_BINARY)
    info(f"{plist_path.name}: {old}  ->  {new_id}")
    return True


def fix_bundle_ids(app: Path, new_id: str) -> None:
    """app 和它 PlugIns 下的 .xctest 都要改。"""
    targets = [app / "Info.plist"]
    plug = app / "PlugIns"
    if plug.is_dir():
        for d in sorted(plug.iterdir()):
            if d.is_dir() and (d / "Info.plist").exists():
                targets.append(d / "Info.plist")
    if not (app / "Info.plist").exists():
        fail(f"{app}/Info.plist 不存在 —— 这不像一个 .app 包")
    for t in targets:
        set_bundle_id(t, new_id)


def strip_xc_frameworks(app: Path) -> None:
    """删掉内嵌的 Apple XCTest framework。

    只删 Apple 的 XCTest（XCTest.framework / libXCTestSwiftSupport.dylib 等），
    **不碰 WDA 自己的 WebDriverAgentLib.framework**（那是必需的）。

    两个位置都要查:
      app/Frameworks/                    <- xcodebuild 出的包，Apple XCTest 在这
      app/PlugIns/*.xctest/Frameworks/    <- 预编译包在这里，但只有 WebDriverAgentLib（保留）

    预编译/重签的真机包本来就没有 Apple XCTest（出厂即如此），所以通常是空操作。
    """
    apple_xc = ("XCTest.framework", "libXCTestSwiftSupport.dylib", "XCUIAutomation.framework",
                "XCTestCore.framework", "XCTAutomationSupport.framework")
    dirs = []
    fw = app / "Frameworks"
    if fw.is_dir():
        dirs.append(fw)
    plug = app / "PlugIns"
    if plug.is_dir():
        for d in sorted(plug.iterdir()):
            p = d / "Frameworks"
            if p.is_dir():
                dirs.append(p)
    if not dirs:
        info("包内没有任何 Frameworks 目录（预编译真机包本来就没有）")
        return
    removed = []
    for fw in dirs:
        for d in sorted(fw.iterdir()):
            if d.is_dir() and d.name in apple_xc:
                shutil.rmtree(d, ignore_errors=True)
                removed.append(f"{fw.relative_to(app)}/{d.name}")
    if removed:
        info(f"已删除内嵌 Apple XCTest: {', '.join(removed)}")
    else:
        info("没有内嵌的 Apple XCTest（包本来就是干净的）")


def find_tool(name):
    p = shutil.which(name)
    if p:
        return p
    # 常见安装位置
    for cand in (f"/usr/local/bin/{name}", f"/opt/homebrew/bin/{name}", f"{Path.home()}/bin/{name}"):
        if Path(cand).exists():
            return cand
    return None


def sign_with_zsign(args, out_app: Path) -> None:
    zsign = find_tool("zsign")
    if not zsign:
        fail("找不到 zsign。安装:\n"
             "   macOS:  brew install zsign\n"
             "   其他:  https://github.com/zhlyh/zsign/releases 下载二进制")
    cmd = [zsign, "-c", args.p12, "-p", args.password, "-m", args.profile, "-o", str(out_app), str(args.app)]
    if args.entitlements:
        cmd += ["-e", args.entitlements]
    info("执行: " + " ".join(cmd[:2] + ["..."]))
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        fail(f"zsign 失败:\n{r.stdout}\n{r.stderr}")
    for line in (r.stdout + r.stderr).splitlines():
        if line.strip():
            info(line.strip())


def sign_with_resigner(args, out_app: Path) -> None:
    """appium 的 resigner: --wda-path/--p12-cert/--p12-key/--bundle-id/--profile-dir"""
    resigner = find_tool("resigner")
    if not resigner:
        fail("找不到 resigner。安装:\n   npm i -g appium && appium driver install xcuitest")
    profile_dir = str(Path(args.profile).parent) if args.profile else None
    cmd = [resigner, "--wda-path", str(args.app)]
    if args.cert and args.key:
        cmd += ["--p12-cert", args.cert, "--p12-key", args.key]
    elif args.p12:
        cmd += ["--p12-file", args.p12]
    else:
        fail("resigner 需要 --cert/--key 或 --p12")
    cmd += ["--bundle-id", args.bundle_id]
    if profile_dir:
        cmd += ["--profile-dir", profile_dir]
    cmd += ["--outdir", str(out_app.parent)]
    info("执行 resigner ...")
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        fail(f"resigner 失败:\n{r.stdout}\n{r.stderr}")
    for line in (r.stdout + r.stderr).splitlines():
        if line.strip():
            info(line.strip())


def verify(app: Path, bundle_id: str) -> None:
    info("校验:")
    with open(app / "Info.plist", "rb") as f:
        got = plistlib.load(f).get("CFBundleIdentifier")
    if got != bundle_id:
        fail(f"bundle id 不对: 期望 {bundle_id}, 实际 {got}")
    info(f"bundle id = {got}  ✅")
    apple_xc = ("XCTest.framework", "libXCTestSwiftSupport.dylib", "XCUIAutomation.framework",
                "XCTestCore.framework", "XCTAutomationSupport.framework")
    bad = []
    for fw in [app / "Frameworks"] + [d / "Frameworks" for d in (app / "PlugIns").iterdir()
                                       if d.is_dir() and (d / "Frameworks").is_dir()] \
               if (app / "PlugIns").is_dir() else [app / "Frameworks"]:
        if fw.is_dir():
            bad += [f"{fw.relative_to(app)}/{d.name}" for d in fw.iterdir() if d.name in apple_xc]
    if bad:
        info(f"⚠️ 仍残留 Apple XCTest: {bad}（dvt launch 方式可能起不来）")
    else:
        info("无内嵌 Apple XCTest  ✅")
    codesign = find_tool("codesign")
    if codesign:
        r = subprocess.run([codesign, "-dv", str(app)], capture_output=True, text=True)
        for line in r.stderr.splitlines():
            if any(k in line for k in ("Identifier=", "TeamIdentifier=", "Authority=")):
                info(line.strip())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True, help="待签的 WebDriverAgentRunner-Runner.app")
    ap.add_argument("--bundle-id", help="新的 bundle id（如 com.yourcompany.wda.runner）")
    ap.add_argument("--p12", help=".p12 证书（zsign 用）")
    ap.add_argument("--password", help=".p12 密码")
    ap.add_argument("--cert", help=".cer 证书（resigner 用）")
    ap.add_argument("--key", help=".key 私钥（resigner 用）")
    ap.add_argument("--profile", help=".mobileprovision 描述文件")
    ap.add_argument("--entitlements", help="可选：自定义 entitlements plist")
    ap.add_argument("--out", help="输出 .app 路径（默认原地覆盖）")
    ap.add_argument("--no-sign", action="store_true", help="只改 bundle id 和删 XC framework，不签名")
    args = ap.parse_args()

    app = Path(args.app).resolve()
    if not app.is_dir():
        fail(f"找不到 {app}")

    print("=" * 60)
    print(" WDA 重签")
    print("=" * 60)

    print("\n[1/4] 改 bundle id")
    if not args.bundle_id:
        fail("需要 --bundle-id")
    fix_bundle_ids(app, args.bundle_id)

    print("\n[2/4] 删除内嵌 XC framework")
    strip_xc_frameworks(app)

    print("\n[3/4] 签名")
    if args.no_sign:
        info("跳过 (--no-sign)")
    else:
        if args.p12 and args.password:
            sign_with_zsign(args, Path(args.out) if args.out else app)
        elif args.cert and args.key:
            sign_with_resigner(args, Path(args.out) if args.out else app)
        else:
            fail("需要 --p12/--password 或 --cert/--key")

    print("\n[4/4] 校验")
    verify(app, args.bundle_id)

    print("\n" + "=" * 60)
    print("✅ 完成")
    print(f"\n安装到设备:")
    print(f"   xcrun devicectl device install app --device <UDID> {app}")
    print(f"\n启动 WDA (bundle id = {args.bundle_id}):")
    print(f"   pymobiledevice3 developer dvt launch {args.bundle_id}.xctrunner --rsd <addr> <port>")
    print(f"\n注意: 如果换了证书，要在设备上重新信任:")
    print(f"   设置 → 通用 → VPN 与设备管理 → 你的开发者账号 → 信任")
    print("=" * 60)


if __name__ == "__main__":
    main()
