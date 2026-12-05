/**
 * iOS 无线隧道自动重连守护器。
 *
 * 为什么需要：iPhone 息屏会关掉「无线连接」，隧道随即断掉 ——
 * 设备列表里就变成离线，测试也跑不了。用户不可能一直守着点「一键重连」。
 *
 * 策略：
 *   - 只管**用户注册过**的 iOS 设备（记录里有 lanIp + udid 的）
 *   - 每 30 秒巡一轮：隧道还在 → 不动；断了 → 自动重建
 *   - 失败退避 90 秒：设备没解锁/没开无线连接时别一直重试拖垮网络
 *   - 只在「之前连上过」的设备上启用 —— 从没连过的（比如离线旧记录）不主动拉起
 */
const iosWireless = require('./iosWireless');
const { readStore } = require('./store');

const CHECK_INTERVAL_MS = 30000;

let timer = null;
let running = false;

/** 巡一轮：对每个已注册的 iOS 设备确保有可用隧道 */
async function sweep() {
  if (running) return;
  running = true;
  try {
    const store = readStore();
    const iosDevices = (store.savedDevices || []).filter(
      (d) => (d.mode === 'ios-wda' || String(d.serial || '').startsWith('ios://')) && d.udid && d.lanIp
    );
    if (!iosDevices.length) return;

    for (const d of iosDevices) {
      // 用户刚手动取消过 → 这段时间别自动拉起来
      if (iosWireless.isSuppressed(d.udid)) continue;

      const active = iosWireless.findByUdid(d.udid);
      if (active && (active.state === 'ready' || active.state === 'starting')) continue;

      // 没有活跃连接 → 可能是刚重启过服务，或隧道断了 → 自动拉起
      const r = await iosWireless.ensureConnection({
        udid: d.udid,
        host: d.lanIp,
        bundle: d.wdaBundleId,
      });
      if (r.created) {
        console.log(`[AutoQA] 自动重建 ${d.name}（${d.lanIp}）的无线隧道`);
      }
    }
  } catch (err) {
    console.log(`[AutoQA] 自动重连巡检出错：${err?.message || err}`);
  } finally {
    running = false;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(sweep, CHECK_INTERVAL_MS);
  timer.unref?.();
  // 启动后先等一会儿再巡第一轮 —— 避免和服务启动抢设备
  setTimeout(sweep, 8000).unref?.();
  console.log(`[AutoQA] iOS 无线隧道自动重连已启用（每 ${CHECK_INTERVAL_MS / 1000} 秒巡检一次）`);
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = { start, stop, sweep, CHECK_INTERVAL_MS };
