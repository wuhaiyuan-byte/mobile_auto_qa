#!/usr/bin/env node
/**
 * 设备数据迁移：按「物理设备唯一编号」整理已有数据。
 *
 * 解决三件事：
 *   1. 同一台手机在 savedDevices 里有多条（IP:port 版 + mDNS 版）→ 合并成一条
 *   2. deviceSettings 按会变的地址散落（同一台手机 8 条）→ 归并到 deviceKey
 *   3. 老记录补上 deviceKey 字段
 *
 * 用法：node deploy/migrate-device-identity.js [--dry-run]
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const { deviceIdentityKey } = require(path.join(ROOT, 'server', 'deviceIdentity.js'));
const { readStore, writeStore } = require(path.join(ROOT, 'server', 'store.js'));

const dryRun = process.argv.includes('--dry-run');

console.log(dryRun ? '（试运行，不会写盘）' : '迁移设备身份数据…');
const store = readStore();
const saved = store.savedDevices || [];
const settings = store.deviceSettings || {};

// ① 合并 savedDevices —— 同 deviceKey 只留最新的一条
const byKey = new Map();
const merged = [];
for (const d of saved) {
  const key = d.deviceKey || deviceIdentityKey(d);
  d.deviceKey = key;
  const prev = byKey.get(key);
  if (!prev) {
    byKey.set(key, d);
    merged.push(d);
    continue;
  }
  // 重复：保留信息更全的那条（更新时间新的、字段全的）
  const newer =
    String(d.createdAt || '') > String(prev.createdAt || '') ? d : prev;
  const older = newer === d ? prev : d;
  newer.serial = newer.serial || older.serial;
  newer.ip = newer.ip || older.ip;
  newer.port = newer.port ?? older.port;
  newer.mdnsInstance = newer.mdnsInstance || older.mdnsInstance;
  newer.udid = newer.udid || older.udid;
  newer.lanIp = newer.lanIp || older.lanIp;
  newer.wdaBundleId = newer.wdaBundleId || older.wdaBundleId;
  newer.model = newer.model || older.model;
  newer.modelCode = newer.modelCode || older.modelCode;
  newer.name = newer.name || older.name;
  const idx = merged.indexOf(older);
  if (idx >= 0) merged[idx] = newer;
  else byKey.set(key, newer);
  console.log(`  · 合并重复设备：${older.name || older.serial} → ${newer.name || newer.serial}`);
}
store.savedDevices = merged;

// ② deviceSettings 归并到 deviceKey
const newSettings = {};
let moved = 0;
for (const [k, v] of Object.entries(settings)) {
  // 找到这个 key 属于哪台设备
  let owner = null;
  for (const d of merged) {
    if (d.serial === k || (d.mdnsInstance && k.startsWith(d.mdnsInstance))) {
      owner = d;
      break;
    }
    if (d.udid && k.includes(d.udid)) {
      owner = d;
      break;
    }
    if (d.ip && k.startsWith(`${d.ip}:`)) {
      owner = d;
      break;
    }
  }
  const targetKey = owner ? owner.deviceKey : k;
  if (!newSettings[targetKey]) {
    newSettings[targetKey] = v;
  } else {
    // 已有同设备的设置：保留当前生效的值，只补缺失字段
    newSettings[targetKey] = { ...v, ...newSettings[targetKey] };
    moved++;
  }
  if (targetKey !== k) moved++;
}
store.deviceSettings = newSettings;

console.log(`\n  savedDevices : ${saved.length} → ${merged.length}`);
console.log(`  deviceSettings: ${Object.keys(settings).length} → ${Object.keys(newSettings).length}（归并 ${moved} 处）`);
console.log('\n  设备唯一编号：');
for (const d of merged) {
  console.log(`    ${(d.name || '?').padEnd(26)} ${d.deviceKey}`);
}

if (!dryRun) {
  writeStore(store);
  console.log('\n✅ 已写盘');
} else {
  console.log('\n（试运行结束，未写盘）');
}
