/**
 * 从执行日志里提取「失败原因」。
 *
 * 为什么要专门做这个：
 * 一次盲测会产生 100~200 行日志（Midscene CLI 的原始输出），
 * 真正的错误往往在中间偏前的位置 —— 界面只显示尾部时完全看不到。
 *
 * 提取策略：
 *   ① 把日志按**盲测三段式**（① 探索 / ② 规划 / ③ 执行）切成段
 *   ② 收集每一段里的错误行
 *   ③ **主因 = 最后一个出错阶段的第一条错误**（最终导致失败的那个）
 *      其它阶段的错误作为「相关错误」一并给出（往往是连锁反应）
 *   ④ 把已知错误模式翻译成**可执行的处置建议**（用户看到就能立刻行动）
 */

/** 已知错误模式 → 人话建议 */
const ERROR_HINTS = [
  {
    test: /WebDriverAgent is not reachable|Failed to start WebDriverAgent/i,
    title: 'iOS 设备的 WebDriverAgent 没起来',
    advice:
      'iOS 要求手机处于「已解锁 + 屏幕常亮」状态才会启动 WDA。请解锁手机并保持屏幕亮着，然后重新运行。',
  },
  {
    test: /planning cycle limit|replanningCycleLimit/i,
    title: '模型在规划阶段陷入循环，未能得出计划',
    advice:
      '模型反复重规划却走不出去（达到轮次上限）。可以：① 换一个规划能力更强的模型；② 把盲测档位调成「初步」缩小范围；③ 换一个更明确的主题词。',
  },
  {
    test: /Request timeout after|ETIMEDOUT|read timeout/i,
    title: '模型请求超时',
    advice:
      '模型 30 秒内没有返回。可能是模型响应慢或网络抖动 —— 可以重试一次；若频繁超时，换一个响应更快的模型。',
  },
  {
    test: /device not found|device '.*' not found|device offline/i,
    title: '目标设备已掉线',
    advice:
      'adb 里已经没有这台设备了。Android 请检查无线调试是否被系统关闭（vivo 息屏会关），必要时在手机上重新开启「无线调试」；iOS 请检查无线隧道是否还在。',
  },
  {
    test: /Failed to fetch|screenshot.*fail|ECONNREFUSED|connect.*timeout/i,
    title: '连不上目标设备',
    advice: '设备通道不可用。确认设备在线、Wi-Fi 正常，然后点「一键重连」再重试。',
  },
  {
    test: /LLM|model.*(not|un)(available|reachable)|401|403|unauthorized|api key|Invalid.*model/i,
    title: '模型调用失败',
    advice: '检查「双模型路由配置」里的模型名、API Key 与额度设置。',
  },
  {
    test: /element.*not found|locate.*fail|assert.*fail|expect.*fail/i,
    title: '页面元素没找到',
    advice:
      '可能是页面还没加载完，或实际界面与预期不一致。可以先用「看画面」确认当前页面状态，再调整步骤描述。',
  },
  {
    test: /insufficient|quota|rate limit|429/i,
    title: '模型额度或频率限制',
    advice: '模型调用被限流或额度不足，稍后重试或换用额度更充足的模型。',
  },
];

/** 明显是噪音、不该当"失败原因"的行 */
const NOISE_PATTERNS = [
  /^at\s+\S+/, // 堆栈帧
  /^\/|^[A-Za-z]:\\/, // 文件路径
  /node_modules|site-packages|\.mjs:\d+|\.ts:\d+|\.js:\d+/, // 源码路径
  /^\s*$/,
  /Welcome to @midscene|Executing YAML files|^\s*-\s+\/|📋 Execution plan|Concurrency:|Keep window:|Headed:|Continue on error:|Retry:|Share browser context:|Reuse browser page:|Summary output:/,
  /^\s*(Total files|Successful|Failed|Partial failed|Not executed|Duration|Summary):/,
];

/** 看起来像错误的行 */
const ERROR_LINE = /(^|\s)(error|Error|ERROR|错误|失败|Failed|fail)([:：]|\s)/;

/** 阶段标记（盲测三段式） */
const PHASE_MARK = /[①②③]/;

/**
 * 收集所有错误行，并按阶段分组。
 *
 * 打分：含 `Error:`/`error:` 具体信息的行得分最高 ——
 * Midscene 的汇总标题（`❌ Failed files`）虽然也像错误，但信息量为零。
 * @param {string[]} logs
 * @returns {Array<{phase:string, body:string, line:string, score:number}>}
 */
function collectErrors(logs) {
  const list = Array.isArray(logs) ? logs : [];
  const out = [];
  let phase = '';
  for (const raw of list) {
    const line = String(raw || '');
    if (!line.trim()) continue;
    const body = line.replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, '');
    if (!body.trim()) continue;
    // 阶段标记行：更新当前阶段
    if (PHASE_MARK.test(body) && /(探索|规划|按计划执行)/.test(body)) {
      phase = body.trim().replace(/^[▶◼◌]\s*/u, '');
      continue;
    }
    if (NOISE_PATTERNS.some((p) => p.test(body))) continue;
    if (!ERROR_LINE.test(body)) continue;
    // "  error:" 这种光秃秃的行本身没信息，跳过（下一行才是完整错误）
    if (/^error[:：]\s*$/i.test(body)) continue;
    // 信息量打分
    let score = 1;
    if (/\berror:\s*\S/i.test(body)) score += 3;
    if (body.length > 40) score += 1;
    // 纯标题行（如「❌ Failed files」）信息量最低
    if (/^[❌✘✗]\s*[^:：]{0,40}$/u.test(body)) score -= 2;
    if (score <= 0) continue;
    out.push({ phase, body, line, score });
  }
  return out;
}

function makeHint(body, phase) {
  for (const h of ERROR_HINTS) {
    if (h.test.test(body)) {
      return {
        title: h.title,
        message: body.slice(0, 400),
        advice: h.advice,
        hint: h.title,
        phase,
      };
    }
  }
  return {
    title: '执行失败',
    message: body.slice(0, 400),
    advice: '展开下方「完整日志」查看出错前后的上下文。',
    phase,
  };
}

/**
 * @param {string[]} logs
 * @returns {{title:string, message:string, advice:string, hint?:string, at?:string,
 *            phase?:string, related?:Array<{phase:string,title:string,message:string}>}|null}
 */
function extractRunError(logs) {
  const errors = collectErrors(logs);
  if (!errors.length) return null;

  // 主因 = **最后一个出错阶段**里信息量最高的那条错误
  // （最终导致失败的是最后那个阶段；前面的往往是连锁反应）
  let lastPhase = errors[0].phase;
  for (const e of errors) {
    if (e.phase) lastPhase = e.phase;
  }
  const inLast = errors.filter((e) => e.phase === lastPhase);
  const primary = inLast.slice().sort((a, b) => b.score - a.score)[0] || errors[errors.length - 1];

  const result = makeHint(primary.body, primary.phase || lastPhase);
  result.at = (primary.line.match(/^\[(\d{2}:\d{2}:\d{2})\]/) || [])[1] || '';

  // 其它阶段的相关错误（最多 3 条，每个阶段取信息量最高的一条）
  const seenPhases = new Set([primary.phase]);
  const related = [];
  for (const e of errors) {
    if (related.length >= 3) break;
    if (e.phase && seenPhases.has(e.phase)) continue;
    if (e.phase) seenPhases.add(e.phase);
    const h = makeHint(e.body, e.phase);
    related.push({ phase: e.phase, title: h.title, message: h.message.slice(0, 240) });
  }
  if (related.length) result.related = related;

  return result;
}

/**
 * 日志里的「关键行」—— 阶段进展、错误、警告。
 * 界面上默认只显示这些，剩下的原始输出折叠起来。
 */
function pickKeyLogLines(logs) {
  const list = Array.isArray(logs) ? logs : [];
  const out = [];
  for (const raw of list) {
    const body = String(raw || '').replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, '');
    if (/[▶◼◌✘✗✔✓❌⚠✅⏱📊🔧💡]/u.test(body)) out.push(String(raw));
    else if (ERROR_LINE.test(body) && !NOISE_PATTERNS.some((p) => p.test(body))) out.push(String(raw));
    else if (/启动测试任务|目标设备|模型路由|执行模式|规划完成|执行结束|探索阶段记录/.test(body))
      out.push(String(raw));
  }
  return out;
}

/**
 * 从日志反推三段式阶段（给**历史报告**用）。
 *
 * 新任务会在运行时写入结构化的 `phases`，
 * 但以前跑的报告没有 —— 这里从日志里的阶段标记行还原出来，
 * 这样老报告也能显示「跑到哪一步、哪步失败」。
 */
function parsePhasesFromLogs(logs) {
  const list = Array.isArray(logs) ? logs : [];
  if (!list.length) return null;
  const phases = [];
  const ensure = (key, label) => {
    let p = phases.find((x) => x.key === key);
    if (!p) {
      p = { key, label, status: 'pending', startedAt: null, elapsedMs: 0, detail: '' };
      phases.push(p);
    }
    return p;
  };

  for (const raw of list) {
    const body = String(raw || '').replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, '').trim();
    if (!body) continue;

    // ① 探索摸底 ... 开始 / 结束，退出码 N，耗时 Xs
    let m = body.match(/[▶◼]\s*①\s*探索摸底(.*?)(?:开始|结束)/u);
    if (m) {
      const p = ensure('explore', '① 探索摸底');
      const isEnd = body.includes('结束');
      const code = (body.match(/退出码\s*(-?\d+)/) || [])[1];
      const secs = (body.match(/耗时\s*([\d.]+)s/) || [])[1];
      if (isEnd) {
        p.status = code === '0' ? 'passed' : 'failed';
        if (secs) p.elapsedMs = Math.round(Number(secs) * 1000);
        p.detail = code === '0' ? '探索完成' : `退出码 ${code}`;
      } else {
        p.status = 'running';
        p.detail = m[1]?.trim() || '探索中';
      }
      continue;
    }

    // ② 规划完成：内容清单 N 项 / 测试步骤 M 步
    m = body.match(/规划完成[:：]\s*内容清单\s*(\d+)\s*项\s*\/\s*测试步骤\s*(\d+)\s*步/u);
    if (m) {
      const p = ensure('plan', '② 规划');
      p.status = 'passed';
      p.detail = `清单 ${m[1]} 项 · 计划 ${m[2]} 步`;
      continue;
    }
    if (/规划失败/u.test(body)) {
      const p = ensure('plan', '② 规划');
      p.status = 'failed';
      p.detail = '规划失败（已降级）';
      continue;
    }

    // ③ 按计划执行 · N 步 开始 / 结束
    m = body.match(/[▶◼]\s*③\s*按计划执行\s*·\s*(\d+)\s*步/u);
    if (m) {
      const p = ensure('exec', '③ 按计划执行');
      const isEnd = body.includes('结束');
      const code = (body.match(/退出码\s*(-?\d+)/) || [])[1];
      const secs = (body.match(/耗时\s*([\d.]+)s/) || [])[1];
      if (isEnd) {
        p.status = code === '0' ? 'passed' : 'failed';
        if (secs) p.elapsedMs = Math.round(Number(secs) * 1000);
        p.detail = `${m[1]} 步 · 退出码 ${code}`;
      } else {
        p.status = 'running';
        p.detail = `${m[1]} 步`;
      }
      continue;
    }
  }

  return phases.length ? phases : null;
}

module.exports = {
  extractRunError,
  pickKeyLogLines,
  collectErrors,
  parsePhasesFromLogs,
  ERROR_HINTS,
};
