/**
 * iOS 设备发现相关的脚本路径。
 *
 * 单独一个模块是为了避免 iosWireless ↔ iosRegister 互相 require 成环
 * （两者都需要对方的部分能力）。
 */
const path = require('path');

const DEPLOY_DIR = path.join(__dirname, '..', 'deploy');

/** 按 mobdev2 端口（62078）扫本机网段找 iPhone —— 不依赖 mDNS */
const SCAN_IOS_SCRIPT = path.join(DEPLOY_DIR, 'scan-ios.py');

/** 按配对记录（UDID）并发定位设备在哪台 IP 上 */
const FIND_BY_UDID_SCRIPT = path.join(DEPLOY_DIR, 'find-device-by-udid.py');

module.exports = {
  SCAN_IOS_SCRIPT,
  FIND_BY_UDID_SCRIPT,
};
