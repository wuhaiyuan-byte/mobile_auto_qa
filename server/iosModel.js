/**
 * iOS 设备机型映射：ProductType（如 iPhone11,6 / iPad13,1）→ 人类可读的名字。
 *
 * 为什么需要：平台原本把机型硬编码成 'iPhone'，所以 iPad 加进来也显示成 iPhone。
 * 而 WDA 的 /status 里没有机型信息，只有设备自己报的 ProductType。
 *
 * 原则：**表里没有的不猜** —— 直接显示原始代号，绝不编一个错的名字。
 */

/** iPhone */
const IPHONE_MODELS = {
  'iPhone10,3': 'iPhone X',
  'iPhone10,6': 'iPhone 8',
  'iPhone11,2': 'iPhone XS',
  'iPhone11,6': 'iPhone XS Max',
  'iPhone11,8': 'iPhone XR',
  'iPhone12,1': 'iPhone 11',
  'iPhone12,3': 'iPhone 11 Pro',
  'iPhone12,5': 'iPhone 11 Pro Max',
  'iPhone12,8': 'iPhone SE (2nd gen)',
  'iPhone13,1': 'iPhone 12 mini',
  'iPhone13,2': 'iPhone 12',
  'iPhone13,3': 'iPhone 12 Pro',
  'iPhone13,4': 'iPhone 12 Pro Max',
  'iPhone14,2': 'iPhone 13 Pro',
  'iPhone14,3': 'iPhone 13 Pro Max',
  'iPhone14,4': 'iPhone 13 mini',
  'iPhone14,5': 'iPhone 13',
  'iPhone14,6': 'iPhone SE (3rd gen)',
  'iPhone14,7': 'iPhone 14',
  'iPhone14,8': 'iPhone 14 Plus',
  'iPhone15,2': 'iPhone 14 Pro',
  'iPhone15,3': 'iPhone 14 Pro Max',
  'iPhone15,4': 'iPhone 15',
  'iPhone15,5': 'iPhone 15 Plus',
  'iPhone16,1': 'iPhone 15 Pro',
  'iPhone16,2': 'iPhone 15 Pro Max',
  'iPhone17,3': 'iPhone 16',
  'iPhone17,4': 'iPhone 16 Plus',
  'iPhone17,5': 'iPhone 16e',
  'iPhone17,1': 'iPhone 16 Pro',
  'iPhone17,2': 'iPhone 16 Pro Max',
};

/** iPad */
const IPAD_MODELS = {
  'iPad11,1': 'iPad mini (5th gen)',
  'iPad11,3': 'iPad Air (3rd gen)',
  'iPad11,4': 'iPad Air (3rd gen)',
  'iPad11,6': 'iPad (8th gen)',
  'iPad11,7': 'iPad (8th gen)',
  'iPad12,1': 'iPad (9th gen)',
  'iPad12,2': 'iPad (9th gen)',
  'iPad13,1': 'iPad Air (4th gen)',
  'iPad13,2': 'iPad Air (4th gen)',
  'iPad13,4': 'iPad (10th gen)',
  'iPad13,5': 'iPad (10th gen)',
  'iPad13,6': 'iPad (10th gen)',
  'iPad13,7': 'iPad (10th gen)',
  'iPad13,16': 'iPad Air (5th gen)',
  'iPad13,17': 'iPad Air (5th gen)',
  'iPad13,18': 'iPad (10th gen)',
  'iPad14,1': 'iPad mini (6th gen)',
  'iPad14,2': 'iPad mini (6th gen)',
  'iPad14,3': 'iPad Pro 11" (4th gen)',
  'iPad14,4': 'iPad Pro 11" (4th gen)',
  'iPad14,5': 'iPad Pro 12.9" (6th gen)',
  'iPad14,6': 'iPad Pro 12.9" (6th gen)',
  'iPad16,3': 'iPad Pro 11" (M4)',
  'iPad16,4': 'iPad Pro 11" (M4)',
  'iPad16,5': 'iPad Pro 13" (M4)',
  'iPad16,6': 'iPad Pro 13" (M4)',
};

/** iPod touch */
const IPOD_MODELS = {
  'iPod9,1': 'iPod touch (7th gen)',
};

/**
 * 机型代号 → 展示名。
 *
 * @param {string} productType 设备报的 ProductType，如 'iPhone11,6'
 * @returns {{ category: string, name: string }} category 是 iPhone/iPad/iPod/未知
 */
function resolveIosModel(productType) {
  const raw = String(productType || '').trim();
  if (!raw) return { category: 'iOS', name: 'iOS 设备' };

  if (IPHONE_MODELS[raw]) return { category: 'iPhone', name: IPHONE_MODELS[raw] };
  if (IPAD_MODELS[raw]) return { category: 'iPad', name: IPAD_MODELS[raw] };
  if (IPOD_MODELS[raw]) return { category: 'iPod', name: IPOD_MODELS[raw] };

  // 表里没有：按前缀猜「是什么品类」，但型号名保持原始代号不编造
  if (raw.startsWith('iPhone')) return { category: 'iPhone', name: raw };
  if (raw.startsWith('iPad')) return { category: 'iPad', name: raw };
  if (raw.startsWith('iPod')) return { category: 'iPod', name: raw };
  if (raw.startsWith('AppleTV')) return { category: 'Apple TV', name: raw };
  return { category: 'iOS', name: raw };
}

/**
 * 拼出设备列表里显示的名字。
 *
 * 形如：iPhone XS Max（iPhone01） / iPad Air (4th gen)（李工的 iPad）
 * 设备自己没名字时只显示机型名。
 */
function buildIosDisplayName(productType, deviceName) {
  const { category, name } = resolveIosModel(productType);
  const clean = String(deviceName || '').trim();
  if (!clean || clean === name) return name;
  return `${name}（${clean}）`;
}

module.exports = {
  resolveIosModel,
  buildIosDisplayName,
  IPHONE_MODELS,
  IPAD_MODELS,
  IPOD_MODELS,
};
