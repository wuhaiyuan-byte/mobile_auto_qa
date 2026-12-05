#!/usr/bin/env node
/**
 * 发布前自检：确认发布内容里不携带任何手机信息。
 *
 * 检查项：
 *   1. store.json 里没有真机记录 / 设备设置 / 测试报告 / 盲测计划
 *   2. 配对凭据（*.plist）不在版本里
 *   3. 仓库里没有硬编码的真机 IP / UDID / 设备名
 *   4. 跑测产物（手机截图）已清理
 *
 * 用法：node deploy/check-release-clean.js
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const problems = [];
const notes = [];

function rel(p) {
  return path.relative(ROOT, p) || p;
}

// ① store.json
const storePath = path.join(ROOT, 'data', 'store.json');
if (fs.existsSync(storePath)) {
  try {
    const s = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    const realDevices = (s.savedDevices || []).filter((d) => d && d.mode !== 'demo');
    if (realDevices.length) {
      problems.push(
        `store.json 里还有 ${realDevices.length} 台真机：${realDevices
          .map((d) => `${d.name}(${d.serial})`)
          .join('、')}`
      );
    }
    if ((s.reports || []).length) problems.push(`store.json 里还有 ${s.reports.length} 份测试报告`);
    if (Object.keys(s.deviceSettings || {}).length) {
      problems.push(`store.json 里还有 ${Object.keys(s.deviceSettings).length} 条设备设置`);
    }
    if ((s.blindTestPlans || {}).length) {
      problems.push(`store.json 里还有 ${Object.keys(s.blindTestPlans).length} 份盲测计划`);
    }
    if (!s.modelConfig?.defaultModel?.apiKey) {
      notes.push('store.json 里没有模型 API Key —— 首次使用需要在「模型路由」里配置');
    }
  } catch (err) {
    problems.push(`store.json 解析失败：${err.message}`);
  }
}

// ② 配对凭据
const pairDir = path.join(ROOT, 'vendor', 'wda-remote-min', 'pair-record');
if (fs.existsSync(pairDir)) {
  const creds = fs.readdirSync(pairDir).filter((f) => f.endsWith('.plist'));
  if (creds.length) problems.push(`配对凭据还在版本里：${creds.join('、')}`);
}

// ③ 跑测产物
for (const d of ['midscene_run', path.join('.runtime', 'midscene', 'midscene_run')]) {
  const p = path.join(ROOT, d);
  if (fs.existsSync(p)) problems.push(`跑测产物（含手机截图）还在：${rel(p)}`);
}

// ④ 硬编码的真机标识
const PATTERNS = [
  /\b00008020-[0-9A-Fa-f]{16}\b/, // 已知真机 UDID
  /\b00008103-[0-9A-Fa-f]{16}\b/,
  /\b192\.168\.3\.(40|78|224|220|227|216|27)\b/, // 已知真机 IP
];
try {
  const out = execFileSync('git', ['grep', '-nIE', PATTERNS.map((p) => p.source).join('|'), '--', '.'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const lines = out.split('\n').filter(Boolean);
  if (lines.length) {
    problems.push(`代码/文档里还有真机标识（${lines.length} 处）：\n      ${lines.slice(0, 5).join('\n      ')}`);
  }
} catch {
  // git grep 没匹配到时退出码是 1 —— 那是好事
}

// ⑤ 被 Git 跟踪的可疑文件
try {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n');
  const bad = tracked.filter((f) => f.endsWith('.plist') || /midscene_run|\.review/.test(f));
  if (bad.length) problems.push(`这些文件被 Git 跟踪了：${bad.slice(0, 5).join('、')}`);
} catch {
  /* 不是 git 仓库就跳过 */
}

console.log('发布前自检 —— 手机信息残留检查');
if (notes.length) {
  console.log('\n提示：');
  notes.forEach((n) => console.log('  ·', n));
}
if (problems.length) {
  console.log('\n❌ 发现问题：');
  problems.forEach((p) => console.log('  ·', p));
  console.log('\n修复：node deploy/clean-device-data.js --purge-credentials --purge-artifacts');
  process.exit(1);
}
console.log('\n✅ 干净 —— 发布内容不携带任何手机信息');
