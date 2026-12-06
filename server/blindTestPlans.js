/**
 * 盲测测试计划的存储（**独立文件**，不放在 store.json 里）。
 *
 * 为什么独立：
 *   store.json 是 read-modify-write 的，而且**没有锁**。
 *   `/api/devices` 会在读 store 之后 `await` 一堆 adb 查询，
 *   回来时用**旧快照**写回 —— 这期间别的代码写进去的字段会被覆盖掉。
 *   （实测：盲测计划明明写了「测试计划已保存」，store 里却是空的，
 *     因为 /api/devices 的旧快照把它冲掉了。）
 *
 *   盲测计划是独立数据，单独一个文件最干净 —— 彻底避开与
 *   devices / reports / settings 的写冲突。
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PLANS_PATH = path.join(DATA_DIR, 'blind-test-plans.json');

function ensureDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {}
}

/** 读全部计划 */
function readPlans() {
  ensureDir();
  try {
    const raw = fs.readFileSync(PLANS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 原子写 */
function writePlans(plans) {
  ensureDir();
  const tmp = `${PLANS_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(plans || {}, null, 2), 'utf8');
  fs.renameSync(tmp, PLANS_PATH);
}

/**
 * 取某个主题+档位的计划。
 * @param {string} key 形如 `京东app::medium`
 */
function getPlan(key) {
  if (!key) return null;
  const plans = readPlans();
  const p = plans[key];
  return p && Array.isArray(p.steps) && p.steps.length ? p : null;
}

/**
 * 保存计划。
 * @param {string} key
 * @param {object} plan
 */
function savePlan(key, plan) {
  if (!key || !plan) return false;
  try {
    const plans = readPlans();
    plans[key] = {
      ...plan,
      updatedAt: new Date().toISOString(),
    };
    writePlans(plans);
    return true;
  } catch (err) {
    console.error('[blind-test-plans] 保存失败:', err.message);
    return false;
  }
}

/** 删掉某个计划 */
function deletePlan(key) {
  try {
    const plans = readPlans();
    if (plans[key]) {
      delete plans[key];
      writePlans(plans);
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = { readPlans, getPlan, savePlan, deletePlan, PLANS_PATH };
