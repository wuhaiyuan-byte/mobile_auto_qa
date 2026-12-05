/**
 * iPhone 设备注册 —— 「上传配对记录 → 自动认出新设备」。
 *
 * 解决的问题：换一台新 iPhone 时，平台需要知道三件事：
 *   1. 配对记录（设备凭据）—— 只能由用户提供，这是唯一的硬性输入
 *   2. WDA 的 bundle id —— 不同设备可能签成不同的 bundle id
 *   3. 签名身份（谁签的）—— 方便肉眼确认，避免连错设备
 *
 * 这三件事里，2 和 3 都能从设备上自动读出来（pymobiledevice3 apps list
 * 会给出 CFBundleIdentifier / SignerIdentity / Entitlements），
 * 所以**用户只需要给一个文件：<UDID>.plist**。
 *
 * 本模块不改动既有的连接流程（「iPhone 无线连接」「iOS 已有 WDA 地址」
 * 都保持原样），只是新增一条注册路径。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const { resolvePmdPython, resolvePmdBin } = require('./iosWireless');
const { SCAN_IOS_SCRIPT, FIND_BY_UDID_SCRIPT } = require('./iosScan');

// 配对记录里必须存在的字段（缺一就不是有效的 lockdown 配对记录）
const REQUIRED_PAIR_FIELDS = [
  'HostID',
  'SystemBUID',
  'DeviceCertificate',
  'HostCertificate',
  'HostPrivateKey',
  'RootCertificate',
  'RootPrivateKey',
  'EscrowBag',
];

// pymobiledevice3 默认的配对记录目录（用户级 / root 级）
const USER_PAIR_DIR = path.join(os.homedir(), '.local', 'share', 'pymobiledevice3');
const ROOT_PAIR_DIR = '/root/.local/share/pymobiledevice3';

/** UDID 形如 00008020-001C181811A3002E（16 位十六进制 + 连字符） */
const UDID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}$/;

function isUdid(value) {
  return UDID_RE.test(String(value || '').trim());
}

/** 从文件名里取 UDID：<UDID>.plist */
function udidFromFilename(filename) {
  const base = path.basename(String(filename || '')).replace(/\.plist$/i, '');
  return isUdid(base) ? base.toUpperCase() : null;
}

/**
 * 校验一个配对记录文件。
 *
 * 用 pymobiledevice3 的 venv python 解析（plistlib 原生支持二进制与 XML plist），
 * 免得为此在 Node 侧引一个新依赖。
 */
function validatePairRecord(buffer, filename) {
  return new Promise((resolve) => {
    const python = resolvePmdPython();
    const tmpDir = path.join(os.tmpdir(), 'autoqa-pair');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpFile = path.join(tmpDir, `check-${Date.now()}.plist`);
    fs.writeFileSync(tmpFile, buffer);

    const script = `
import json, plistlib, sys
try:
    with open(sys.argv[1], 'rb') as f:
        d = plistlib.load(f)
except Exception as e:
    print(json.dumps({'ok': False, 'error': f'不是有效的 plist 文件：{e}'}))
    sys.exit(0)
required = ${JSON.stringify(REQUIRED_PAIR_FIELDS)}
missing = [k for k in required if k not in d]
if missing:
    print(json.dumps({'ok': False, 'error': '缺少配对记录必需字段：' + ', '.join(missing)}))
    sys.exit(0)
print(json.dumps({
    'ok': True,
    'hostId': d.get('HostID'),
    'systemBuid': d.get('SystemBUID'),
    'wifiMac': d.get('WiFiMACAddress'),
    'fieldCount': len(d),
}))
`;
    execFile(
      python,
      ['-c', script, tmpFile],
      { timeout: 15000 },
      (err, stdout, stderr) => {
        try { fs.unlinkSync(tmpFile); } catch {}
        const text = String(stdout || '').trim();
        if (!text) {
          resolve({
            ok: false,
            error: `无法校验配对记录${err ? `：${String(stderr || err.message).split('\n').slice(-1)[0]}` : ''}`,
          });
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(text.split('\n').filter(Boolean).pop());
        } catch {
          resolve({ ok: false, error: '配对记录校验返回了无法解析的结果' });
          return;
        }
        resolve(parsed);
      }
    );
  });
}

/**
 * 安装配对记录到两个位置：
 *   - 用户目录：平台自己读（apps list / lockdown info）
 *   - root 目录：隧道以 root 跑时读（wifi.sh 内部起 tun-wifi.py）
 *
 * root 那份需要 sudo —— 与建隧道是同一条 sudo 规则，不额外增加门槛。
 * 写不进去不算致命（用户目录那份仍能用于探测），但要如实上报。
 */
async function installPairRecord(udid, buffer) {
  fs.mkdirSync(USER_PAIR_DIR, { recursive: true });
  const userPath = path.join(USER_PAIR_DIR, `${udid}.plist`);
  const result = { user: false, userPath, root: false, rootPath: null, rootError: '' };

  // 用户目录那份：已存在的文件可能是 root 装的（setup.sh 以 root 跑过），
  // 直接写会 EACCES —— 这种情况改用 sudo 覆盖。
  try {
    fs.writeFileSync(userPath, buffer, { mode: 0o600 });
    try { fs.chmodSync(userPath, 0o600); } catch {}
    result.user = true;
  } catch (err) {
    if (err.code !== 'EACCES' && err.code !== 'EPERM') {
      result.rootError = `写入用户目录失败：${err.message}`;
      return result;
    }
    // 落到下面的 sudo 流程
  }

  // root 那份（隧道以 root 跑时读的就是这里）+ 必要时覆盖用户目录那份。
  // 一次 sudo 调用搞定两处，避免两次提权。
  const rootTmp = path.join(os.tmpdir(), `autoqa-pair-${udid}.plist`);
  try {
    fs.writeFileSync(rootTmp, buffer, { mode: 0o600 });
  } catch (err) {
    result.rootError = `无法写入临时文件：${err.message}`;
    return result;
  }

  const script = [
    `mkdir -p ${ROOT_PAIR_DIR}`,
    `cp ${rootTmp} ${ROOT_PAIR_DIR}/${udid}.plist`,
    `chmod 600 ${ROOT_PAIR_DIR}/${udid}.plist`,
    // 用户目录那份如果是 root 拥有的，也要能覆盖掉（否则平台自己读不到）
    `mkdir -p ${USER_PAIR_DIR}`,
    `cp ${rootTmp} ${USER_PAIR_DIR}/${udid}.plist`,
    `chmod 600 ${USER_PAIR_DIR}/${udid}.plist`,
  ].join(' && ');

  const sudoResult = await new Promise((resolve) => {
    execFile('sudo', ['-n', 'bash', '-c', script], { timeout: 20000 }, (err) => {
      try { fs.unlinkSync(rootTmp); } catch {}
      resolve(err ? { ok: false, error: err } : { ok: true });
    });
  });

  if (!sudoResult.ok) {
    result.rootError =
      '无法写入 root 目录（需要免密 sudo）—— 建隧道时可能读不到该配对记录';
    return result;
  }
  result.root = true;
  result.rootPath = path.join(ROOT_PAIR_DIR, `${udid}.plist`);
  result.user = true;
  return result;
}

/**
 * 探测设备信息与 WDA 签名。
 *
 * 两步：
 *   1. lockdown info → 设备名 / iOS 版本
 *   2. apps list      → 设备上装了什么 app，从中认出 WDA 及其签名
 *
 * 第 2 步是「万一不是这个签名」的答案：不管 bundle id 是什么、
 * 用谁的证书签的，都能自动认出来。
 */
function probeDevice(host, udid) {
  return new Promise((resolve) => {
    const pmd = resolvePmdBin();
    if (!pmd) {
      resolve({ ok: false, error: '找不到 pymobiledevice3，无法探测设备' });
      return;
    }

    const python = resolvePmdPython();
    const script = `
import asyncio, json, subprocess, sys
host, udid, pmd = sys.argv[1], sys.argv[2], sys.argv[3]
out = {'ok': False, 'device': None, 'wda': None, 'wdaCandidates': [], 'error': None,
       'matchedRecord': False}

# 1) 用「只提供这一份配对记录」的方式连接 —— 设备接受它才算对上号。
#    不指定 udid 的话，lockdown 会随便挑一条已知的记录，
#    结果任何设备都像是我们的（这是之前踩到的坑）。
async def probe_device():
    from pymobiledevice3.lockdown import create_using_mobdev2
    kwargs = {'hostname': host}
    if udid:
        kwargs['udid'] = udid
    lockdown = await create_using_mobdev2(**kwargs)
    try:
        # all_values 才是真正的值字典。
        # lockdown.get_value(key) 返回的是包装对象（dict），不是字符串 —— 直接用会渲染成 [object Object]。
        values = getattr(lockdown, 'all_values', None)
        if not isinstance(values, dict):
            values = {}
        info = {
            'name': values.get('DeviceName'),
            'iosVersion': values.get('ProductVersion'),
            'udid': values.get('UniqueDeviceID'),
            'model': values.get('ProductType'),
            'productType': values.get('ProductType'),
            'ip': host,
        }
        out['matchedRecord'] = True
        return info
    finally:
        try:
            await lockdown.close()
        except Exception:
            pass

try:
    out['device'] = asyncio.run(probe_device())
except Exception as e:
    out['error'] = f'连接设备失败：{type(e).__name__}: {e}'

# 2) apps list → 找出 WDA（用能连上的那次）
def looks_like_wda(app_id, meta):
    hay = ' '.join([str(app_id), str(meta.get('CFBundleDisplayName', '')),
                    str(meta.get('CFBundleName', ''))]).lower()
    return 'webdriveragent' in hay or 'wda' in hay or 'xctrunner' in hay

if out['matchedRecord']:
    try:
        r = subprocess.run([pmd, 'apps', 'list', '--mobdev2-host', host],
                           capture_output=True, text=True, timeout=60)
        apps = json.loads(r.stdout) if r.stdout.strip().startswith('{') else {}
        cands = []
        for app_id, meta in apps.items():
            if not isinstance(meta, dict):
                continue
            ent = meta.get('Entitlements') or {}
            cands.append({
                'bundleId': app_id,
                'displayName': meta.get('CFBundleDisplayName') or app_id,
                'signerIdentity': meta.get('SignerIdentity') or '',
                'teamId': ent.get('com.apple.developer.team-identifier') or '',
                'version': meta.get('CFBundleShortVersionString') or '',
                'isWda': looks_like_wda(app_id, meta),
            })
        out['wdaCandidates'] = cands
        wdas = [c for c in cands if c['isWda']]
        if wdas:
            out['wda'] = wdas[0]
    except Exception as e:
        out['error'] = (out['error'] or '') + f' 读取应用列表失败：{e}'

out['ok'] = out['matchedRecord']
print(json.dumps(out, ensure_ascii=False))
`;
    execFile(python, ['-c', script, host, udid || '', pmd], { timeout: 120000 }, (err, stdout, stderr) => {
      const text = String(stdout || '').trim().split('\n').filter(Boolean).pop() || '';
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        resolve({
          ok: false,
          error: `探测失败${err ? `：${String(stderr || err.message).split('\n').slice(-1)[0]}` : ''}`,
        });
        return;
      }
      resolve(parsed);
    });
  });
}

/**
 * 按配对记录找出设备在哪台 IP 上。
 *
 * 身份锚点是**配对记录本身**：只向设备提供这一份记录，设备接受它就说明
 * 「这台机器就是它」。
 * （MAC 这条路走不通 —— 配对记录里是出厂真实 MAC，网络上 ARP 是 iOS 随机化的
 *   私有地址，两者对不上。）
 *
 * 候选 IP 来自 62078 端口扫描（只有 iPhone 开这个口，不会误报），
 * 然后**并发**探测 —— 逐台串行试要 8 秒 × N 台，并发就一次往返。
 */
function findDeviceByUdid(udid) {
  return new Promise((resolve) => {
    // ① 候选 IP
    execFile(
      'python3',
      [SCAN_IOS_SCRIPT, '--timeout', '0.4'],
      { timeout: 120000 },
      (scanErr, scanOut) => {
        const ips = String(scanOut || '')
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => /^\d+\.\d+\.\d+\.\d+$/.test(l));
        if (!ips.length) {
          resolve({
            ok: false,
            error: '没扫到局域网里的 iPhone —— 请确认设备与本机同一网段、已开启「无线连接」',
          });
          return;
        }

        // ② 并发探测
        const python = resolvePmdPython();
        const args = [FIND_BY_UDID_SCRIPT, ...(udid ? [`udid=${udid}`] : []), ...ips];
        execFile(python, args, { timeout: 120000 }, (err, stdout) => {
          const text = String(stdout || '').trim().split('\n').filter(Boolean).pop() || '';
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            resolve({ ok: false, error: `探测失败${err ? `：${String(err.message).slice(0, 120)}` : ''}` });
            return;
          }
          if (!parsed.ok || !parsed.device) {
            resolve({
              ok: false,
              error: `扫到 ${ips.length} 台设备，但没有一台接受这份配对记录 —— 记录可能不是这台机器的`,
              probed: parsed.probed || ips.length,
            });
            return;
          }
          resolve({
            ok: true,
            ip: parsed.device.ip,
            device: parsed.device,
          });
        });
      }
    );
  });
}

/**
 * 定位设备在哪台 IP 上。
 *
 * 优先级：
 *   ① **已知 IP 优先** —— 设备的局域网 IP 一般不变，
 *      直接拿记录里的 lanIp 配这份 plist 试一次，1 秒内出结果。
 *   ② 匹配不到再退回「扫网段 + 并发探测」——
 *      只向设备提供这一份记录，设备接受它就说明「这台机器就是它」。
 *
 * （MAC 这条路走不通 —— 配对记录里是出厂真实 MAC，网络上 ARP 是 iOS
 *   随机化的私有地址，两者对不上。）
 */
async function locateDevice(udid, knownIp) {
  // ① 已知 IP
  if (knownIp && /^\d+\.\d+\.\d+\.\d+$/.test(String(knownIp))) {
    const r = await probeDevice(knownIp, udid);
    if (r.ok && r.device) {
      return {
        ok: true,
        ip: knownIp,
        via: 'known-ip',
        device: r.device,
        wda: r.wda,
        wdaCandidates: r.wdaCandidates,
      };
    }
  }

  // ② 退回：扫 + 并发探测
  const found = await findDeviceByUdid(udid);
  if (!found.ok) {
    return { ok: false, error: found.error };
  }
  // 找到 IP 后再补一次完整探测（WDA / 签名）
  const r = await probeDevice(found.ip, udid);
  if (!r.ok) {
    return { ok: false, error: `设备在 ${found.ip}，但读取信息失败：${r.error || '未知原因'}` };
  }
  return {
    ok: true,
    ip: found.ip,
    via: 'scan',
    device: r.device,
    wda: r.wda,
    wdaCandidates: r.wdaCandidates,
  };
}

module.exports = {
  validatePairRecord,
  installPairRecord,
  probeDevice,
  findDeviceByUdid,
  locateDevice,
  udidFromFilename,
  isUdid,
  USER_PAIR_DIR,
  ROOT_PAIR_DIR,
};
