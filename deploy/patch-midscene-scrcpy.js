#!/usr/bin/env node
/**
 * 幂等补丁：开启 Midscene 内置的 scrcpy 截图通道。
 *
 * 背景
 * ----
 * Midscene 1.18.3 的 @midscene/android 里，scrcpy 截图通道被写死为关闭：
 *
 *     const DEFAULT_SCRCPY_CONFIG = { enabled: false, ... };
 *
 * 结果是：CLI / YAML 跑 Android 任务时，每张截图都走 `adb exec-out screencap`，
 * 在 Wi-Fi ADB 下实测 **1.4s/帧、2.7MB/帧**（0.7fps）。一次 AI 动作要抓两张图
 * （动作前 + 动作后），光截图开销就 ~2.8s/步 —— 这是测试慢、以及「动作瞬间抓到
 * 还没渲染完的画面」的直接原因。
 *
 * 打开后走 scrcpy H.264 通道，帧率与延迟提升一个数量级，而且 Midscene 自带
 * 「等最新关键帧」的取帧语义。
 *
 * 需要覆盖的产物（@midscene/android 的 package.json exports）：
 *   - dist/es/430.mjs   ← CLI 的 `await import("@midscene/android")` 实际加载的就是它
 *   - dist/lib/index.js ← require 入口
 *   - dist/lib/cli.js   ← CJS CLI 产物
 *
 * 用法
 * ----
 *   node deploy/patch-midscene-scrcpy.js            # 应用补丁
 *   node deploy/patch-midscene-scrcpy.js --check    # 只检查状态
 *
 * 幂等：重复执行安全；@midscene 升级后补丁会失效，重新执行即可。
 * （deploy/update.sh 会在每次更新后自动调用本脚本。）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ANDROID_PKG = path.join(ROOT, '.runtime', 'midscene', 'node_modules', '@midscene', 'android');

// 匹配 DEFAULT_SCRCPY_CONFIG 里的 enabled: false（兼容不同产物的缩进）
const PATTERN = /(const DEFAULT_SCRCPY_CONFIG\s*=\s*\{\s*\n\s*)enabled:\s*false,/;

function candidateFiles() {
  const files = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'types') continue;
        walk(full);
      } else if (/\.(js|mjs|cjs)$/.test(entry.name)) {
        files.push(full);
      }
    }
  };
  walk(path.join(ANDROID_PKG, 'dist'));
  return files;
}

function main() {
  const checkOnly = process.argv.includes('--check');
  if (!fs.existsSync(ANDROID_PKG)) {
    console.error(`[patch-midscene-scrcpy] 找不到 ${ANDROID_PKG}`);
    console.error('[patch-midscene-scrcpy] 请确认 .runtime/midscene 已安装 @midscene/cli');
    process.exit(2);
  }

  const files = candidateFiles();
  let changed = 0;
  let already = 0;
  const unmatched = [];

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    if (!src.includes('DEFAULT_SCRCPY_CONFIG')) continue;
    const match = src.match(PATTERN);
    if (!match) {
      // 已经是 enabled: true（说明之前打过补丁）
      if (/const DEFAULT_SCRCPY_CONFIG\s*=\s*\{\s*\n\s*enabled:\s*true,/.test(src)) {
        already += 1;
      } else {
        unmatched.push(file);
      }
      continue;
    }
    if (checkOnly) continue;
    const patched = src.replace(PATTERN, '$1enabled: true,');
    if (patched === src) {
      unmatched.push(file);
      continue;
    }
    fs.writeFileSync(file, patched, 'utf8');
    changed += 1;
  }

  if (unmatched.length) {
    console.error('[patch-midscene-scrcpy] 以下文件结构与预期不符，请人工确认：');
    unmatched.forEach((f) => console.error(`  - ${path.relative(ROOT, f)}`));
    process.exit(3);
  }

  if (checkOnly) {
    const pending = files.filter((f) => {
      const src = fs.readFileSync(f, 'utf8');
      return src.includes('DEFAULT_SCRCPY_CONFIG') && PATTERN.test(src);
    });
    if (pending.length) {
      console.log(`[patch-midscene-scrcpy] 当前未启用 scrcpy（${pending.length} 个产物待打补丁）`);
    } else {
      console.log('[patch-midscene-scrcpy] scrcpy 截图通道已启用');
    }
    return;
  }

  if (changed > 0) {
    console.log(`[patch-midscene-scrcpy] 已启用 Midscene 的 scrcpy 截图通道（${changed} 个产物）`);
  } else {
    console.log(`[patch-midscene-scrcpy] scrcpy 截图通道已启用（无需改动，${already} 个产物）`);
  }
}

main();
