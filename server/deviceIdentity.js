/**
 * 物理设备的稳定身份（1:1）。
 *
 * 问题：不同平台的「地址」都会变，用地址当身份就会串台 ——
 *   - Android Wi-Fi：serial 是 `IP:端口`，无线调试端口一变就换了身份
 *   - Android mDNS ：serial 是 `adb-<真序列号>-<随机>._adb-tls-connect._tcp`
 *   - iOS         ：serial 是 `ios://[隧道IPv6]:8100`，每次重建隧道都换
 *
 * 结果就是同一台手机在设备列表里出现多条、显示设置散落在好几个 key 上
 * （改了投屏尺寸却不生效）。
 *
 * 这里给出**唯一编号**：
 *   - iOS     → ios:<UDID>                （设备出厂定死，永不变）
 *   - Android → adb:<真序列号>             （USB 与 Wi-Fi 是同一个值）
 *   - demo    → demo:<id>
 *
 * 凡是「同一台设备」的地方（去重、设置、被忽略列表、报告归属）都用它，
 * 地址只作为「怎么连上它」的运行时信息。
 */

/** 从 mDNS 实例名里取出 Android 真序列号 */
function extractAndroidSerial(serialOrInstance) {
  const s = String(serialOrInstance || '').trim();
  if (!s) return '';
  // adb-10AE9T0CLA000HH-WUipxv._adb-tls-connect._tcp
  // adb-10AE9T0CLA000HH-WUipxv        （存库时可能不带域名后缀）
  // adb-10AE9T0CLA000HH
  const base = s.replace(/\._adb-tls-connect\._tcp$/, '');
  const m = base.match(/^adb-(.+)$/);
  if (!m) {
    // 纯 USB 序列号
    if (/^[0-9A-Za-z]{8,}$/.test(s) && !s.includes('.') && !s.includes(':')) return s;
    return '';
  }
  let body = m[1];
  // ADB 无线调试的实例名是 `<真序列号>-<6位随机>`，随机段固定 6 位 —— 去掉它
  const parts = body.split('-');
  if (parts.length >= 2 && parts[parts.length - 1].length === 6) {
    body = parts.slice(0, -1).join('-');
  }
  return body;
}

/** iOS 的 UDID：从 ios:// 记录里取，或直接从字段取 */
function extractIosUdid(device) {
  const direct = String(device?.udid || '').trim();
  if (direct) return direct;
  const serial = String(device?.serial || '');
  const m = serial.match(/\b([0-9A-Fa-f]{8}-[0-9A-Fa-f]{16})\b/);
  if (m) return m[1].toUpperCase();
  return '';
}

/**
 * 算出设备的唯一编号。
 *
 * @param {object} device 至少包含 serial / mode 之一；iOS 设备最好带 udid
 * @returns {string} 形如 `ios:00008020-…` / `adb:10AE9T0CLA000HH` / `demo:xxx`
 */
function deviceIdentityKey(device) {
  const mode = String(device?.mode || '');
  const serial = String(device?.serial || '');

  if (mode === 'demo') {
    return `demo:${String(device?.id || serial || 'unknown')}`;
  }

  // iOS：优先用 UDID（隧道地址里没有 UDID，得靠记录里的字段）
  if (mode === 'ios-wda' || serial.startsWith('ios://')) {
    const udid = extractIosUdid(device);
    if (udid) return `ios:${udid}`;
    // 拿不到 UDID 时退回 mdns/地址（仍然稳定，好过用隧道地址）
    const fallback = device?.lanIp || device?.mdnsInstance || serial;
    return `ios?:${fallback}`;
  }

  // Android：真序列号（USB 与 Wi-Fi 一致）
  const androidSerial =
    extractAndroidSerial(device?.mdnsInstance) ||
    extractAndroidSerial(serial) ||
    extractAndroidSerial(device?.ip ? `${device.ip}` : '');
  if (androidSerial) return `adb:${androidSerial}`;

  // 实在认不出来就用完整 serial（至少不会把两台设备合并）
  return `raw:${serial || device?.id || 'unknown'}`;
}

/** 两个设备是不是同一台（1:1 判定） */
function isSameDevice(a, b) {
  if (!a || !b) return false;
  const ka = deviceIdentityKey(a);
  const kb = deviceIdentityKey(b);
  if (ka === kb) return true;
  // iOS 的兜底键（ios?:…）只在自己内部比较，不与其它类型混淆
  return false;
}

module.exports = {
  deviceIdentityKey,
  isSameDevice,
  extractAndroidSerial,
  extractIosUdid,
};
