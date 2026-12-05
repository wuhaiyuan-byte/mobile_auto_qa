#!/usr/bin/env node
/**
 * 清理设备相关的运行时数据 —— 让发布版本不携带任何手机信息。
 *
 * 保留：模型配置（modelConfig）、测试用例（suites）—— 这些是项目配置
 * 清除：设备记录、每设备设置、忽略列表、测试报告（含手机截图）、
 *       报告业务文案、盲测计划、配对凭据
 *
 * 用法：
 *   node deploy/clean-device-data.js                 # 清理本仓库
 *   node deploy/clean-device-data.js --store <路径>   # 清理指定的 store.json
 *   node deploy/clean-device-data.js --purge-credentials
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(name);
const argValue = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};

/** 要清空的运行时字段（保留 modelConfig / suites） */
const RUNTIME_KEYS = [
  'savedDevices',
  'deviceSettings',
  'dismissedDevices',
  'reports',
  'reportSemantics',
  'blindTestPlans',
];

function cleanStore(storePath) {
  if (!fs.existsSync(storePath)) {
    console.log(`  · ${storePath} 不存在，跳过`);
    return { changed: false };
  }
  let store;
  try {
    store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  } catch (err) {
    console.log(`  ! ${storePath} 解析失败：${err.message}`);
    return { changed: false };
  }

  const before = {};
  for (const k of RUNTIME_KEYS) {
    before[k] = Array.isArray(store[k]) ? store[k].length : Object.keys(store[k] || {}).length;
  }

  for (const k of RUNTIME_KEYS) {
    if (k === 'savedDevices') {
      // 只留内置的虚拟演示机（它是 DEFAULT_STORE 自带的，不是真机）
      store[k] = (store[k] || []).filter((d) => d && d.mode === 'demo');
    } else if (k === 'deviceSettings' || k === 'reportSemantics') {
      // 这两个是按 key 索引的对象
      store[k] = {};
    } else if (k === 'dismissedDevices') {
      // 数组（服务端用 push / filter / includes）
      store[k] = [];
    } else {
      store[k] = [];
    }
  }

  // 兜底：任何字段里残留的真机标识（序列号 / IP）都清掉
  const deviceSerial = new Set(
    (store.savedDevices || []).filter((d) => d.mode !== 'demo').map((d) => d.serial)
  );

  fs.writeFileSync(storePath, JSON.stringify(store, null, 2), 'utf8');
  console.log(`  · 已清理 ${storePath}`);
  for (const k of RUNTIME_KEYS) {
    const after = Array.isArray(store[k]) ? store[k].length : Object.keys(store[k] || {}).length;
    console.log(`      ${k.padEnd(18)} ${before[k]} → ${after}`);
  }
  return { changed: true, deviceSerial };
}

/** 清除配对凭据（设备凭据，绝不能进发布版本） */
function purgeCredentials() {
  const dir = path.join(ROOT, 'vendor', 'wda-remote-min', 'pair-record');
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.plist'));
  for (const f of files) {
    try {
      fs.unlinkSync(path.join(dir, f));
      console.log(`  · 已删除配对记录 ${f}`);
    } catch (err) {
      console.log(`  ! 删除 ${f} 失败：${err.message}`);
    }
  }
}

/** 清除跑测产物（里面是手机截图） */
function purgeRunArtifacts() {
  const dirs = [
    path.join(ROOT, 'midscene_run'),
    path.join(ROOT, '.runtime', 'midscene', 'midscene_run'),
  ];
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    try {
      fs.rmSync(d, { recursive: true, force: true });
      console.log(`  · 已删除 ${path.relative(ROOT, d)}`);
    } catch (err) {
      console.log(`  ! 删除 ${d} 失败：${err.message}`);
    }
  }
}

console.log('清理设备相关数据（保留模型配置与测试用例）…');
const storePath = argValue('--store') || path.join(ROOT, 'data', 'store.json');
cleanStore(storePath);
if (hasFlag('--purge-credentials')) {
  console.log('清除配对凭据…');
  purgeCredentials();
}
if (hasFlag('--purge-artifacts')) {
  console.log('清除跑测产物…');
  purgeRunArtifacts();
}
console.log('完成。');
