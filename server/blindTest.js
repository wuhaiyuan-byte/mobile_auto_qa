/**
 * 盲测引擎：探索 → 规划 → 执行 三段式。
 *
 * 与「固定 steps」流程的区别（这是本模块存在的理由）：
 *   固定 steps：人先写好步骤，机器照着走 → 报告只能说明「走了什么」。
 *   盲测三段：
 *     ① 探索摸底：先搞清楚「这个目标里有什么」→ 产出内容清单（事实）
 *     ② 规划：由模型基于清单自己规划 steps → 产出两层步骤（业务语言 + 可执行指令）
 *     ③ 执行：按计划跑 → 每步结果 + 加载表现
 *   这样报告才是三段对齐的：探索发现 / 规划步骤 / 执行结果。
 *
 * 三档深度（初步 / 中度 / 深度）控制的是：
 *   - 探索能走多远（动作轮数上限 / 时间预算 / 点开几个入口 / 最多几层）
 *   - 规划出多少步、覆盖到什么程度
 */
const yaml = require('js-yaml');

/** 三档深度定义 */
const BLIND_TEST_DEPTHS = {
  light: {
    key: 'light',
    label: '初步',
    description: '快速摸底：看清主要入口，只验证最核心的几条路径',
    maxCycles: 6,
    exploreSeconds: 90,
    openEntries: 2,
    maxLayers: 2,
    planSteps: [3, 4],
    planCoverage: '只覆盖最核心的 3-4 条关键路径，不深入内容页',
  },
  medium: {
    key: 'medium',
    label: '中度',
    description: '标准盲测：覆盖每个一级入口，每个入口验证一个代表性内容',
    maxCycles: 16,
    exploreSeconds: 260,
    openEntries: 6,
    maxLayers: 3,
    planSteps: [5, 8],
    planCoverage: '覆盖每个一级入口，每个入口至少验证一个代表性内容',
  },
  deep: {
    key: 'deep',
    label: '深度',
    description: '全面摸底：所有入口与二级页面都过一遍，每个可测点都排一步',
    maxCycles: 32,
    exploreSeconds: 520,
    openEntries: null,
    maxLayers: null,
    planSteps: [10, 20],
    planCoverage: '每个可测入口都排一个验证步骤，尽量完整覆盖',
  },
};

const DEFAULT_DEPTH = 'medium';

function getDepth(key) {
  return BLIND_TEST_DEPTHS[key] || BLIND_TEST_DEPTHS[DEFAULT_DEPTH];
}

/** 档位下拉（前端用） */
function depthOptions() {
  return Object.values(BLIND_TEST_DEPTHS).map((item) => ({
    key: item.key,
    label: item.label,
    description: item.description,
    exploreSeconds: item.exploreSeconds,
    planSteps: item.planSteps.join('-'),
  }));
}

/**
 * 探索阶段的指令。
 * 关键：探索是「广度优先摸底」，不是「验证功能」—— 只求搞清楚有什么。
 */
function buildExplorationInstruction(theme, depth) {
  const d = getDepth(depth);
  const openText = d.openEntries ? `最多点开 ${d.openEntries} 个` : '都可以点开';
  const layerText = d.maxLayers ? `最多深入 ${d.maxLayers} 层` : '尽量把二级页面也过一遍';
  return [
    `本次任务：探索摸底「${theme}」的**主页**。`,
    '',
    '硬性要求：',
    `1. 先进入「${theme}」的主页（它的资料页 / 功能主页），**不要进私信会话、不要进个人中心**。`,
    '2. 只点击**业务入口**：底部导航栏的分类标签、页面里的内容卡片、文章/商品的标题与封面。',
    '3. **不要点装饰性控件**：圆形图标、三横线列表、九宫格菜单、更多按钮、头像、客服图标等一律不点。',
    `4. 广度优先：把主页上的一级入口 / 分类都过一遍，搞清楚「有哪些」；每个一级入口${openText}代表性内容看一眼。`,
    `5. ${layerText}，但不要做深入阅读。`,
    '6. 绝对不要执行不可逆操作：支付 / 下单 / 提交订单 / 发消息 / 修改个人资料 / 授权登录 / 关注 / 取关。',
    '7. 你的目标是「搞清楚这里有什么」，不是「验证功能是否正常」—— 这一轮不用做质量判断。',
    `8. 最多 ${d.maxCycles} 次操作、约 ${d.exploreSeconds} 秒内完成，看清结构就收手。`,
    '',
    '结束前必须输出（中文）：把你在主页上看到的每个一级入口/分类列出来，每条写「入口名称 + 它下面大概有什么」。',
  ].join('\n');
}

/** 执行阶段的步骤指令（把规划出的可执行指令交给机器） */
function buildExecutionInstruction(step) {
  const title = String(step?.title || '').trim();
  const instruction = String(step?.instruction || '').trim();
  const checks = String(step?.checks || '').trim();
  return [
    title ? `目标：${title}` : '',
    instruction,
    checks ? `完成后确认：${checks}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 生成一个 Midscene YAML（flow 为标准 flow item 数组） */
function buildYaml(flow, { deviceBlock, agentBlock, taskName, tasks }) {
  const doc = {
    ...(deviceBlock || {}),
    agent: agentBlock || {},
    tasks: Array.isArray(tasks) && tasks.length ? tasks : [{ name: taskName || '小程序自动化测试', flow }],
  };
  return yaml.dump(doc, { lineWidth: 120, noRefs: true, forceQuotes: true, quotingType: '"' });
}

/** 探索阶段 YAML */
function buildExplorationYaml({ theme, depth, deviceBlock, agentBlock, baseContext }) {
  const d = getDepth(depth);
  const instruction = [baseContext, '', buildExplorationInstruction(theme, d.key)]
    .filter(Boolean)
    .join('\n');
  return buildYaml([{ ai: instruction }], {
    deviceBlock,
    agentBlock: { ...(agentBlock || {}), replanningCycleLimit: d.maxCycles },
    taskName: `探索摸底 · ${theme}`,
  });
}

/**
 * 执行阶段 YAML。
 *
 * 关键：每个计划步骤单独做成一个 task（而不是塞进同一个 flow）。
 * 这样 Midscene 报告里每个 task 对应一个 execution，执行结果就能**逐条映射回计划步骤**，
 * 报告里的「② 规划步骤」与「③ 执行结果」才是对齐的。
 */
function buildExecutionYaml({ plannedSteps, deviceBlock, agentBlock, theme }) {
  const tasks = (plannedSteps || [])
    .map((step, index) => ({
      name: `${index + 1}. ${String(step?.title || `第 ${index + 1} 步`).slice(0, 40)}`,
      flow: [{ ai: buildExecutionInstruction(step) }],
    }))
    .filter((task) => task.flow[0].ai.trim().length > 0);
  if (!tasks.length) {
    return buildYaml([{ ai: '（没有可执行的计划步骤）' }], {
      deviceBlock,
      agentBlock,
      taskName: `盲测执行 · ${theme}`,
    });
  }
  return buildYaml([], {
    deviceBlock,
    agentBlock,
    taskName: `盲测执行 · ${theme}`,
    tasks,
  });
}

/**
 * 规划阶段的模型调用（一次调用同时产出「内容清单」和「测试步骤」）。
 *
 * 输入：主题 + 档位 + 探索阶段真实走过的动作/画面（事实）
 * 输出：
 *   {
 *     inventory: [{ name, detail }],       // 探索发现（给业务看）
 *     steps: [{ title, instruction, checks }] // 规划步骤（两层：业务语言 + 可执行）
 *   }
 */
function buildPlanningPrompt({ theme, depth, observations }) {
  const d = getDepth(depth);
  return [
    '你是一名资深测试负责人，正在为一个移动端产品设计盲测方案。',
    '',
    `盲测主题：${theme}`,
    `盲测档位：${d.label}（${d.description}）`,
    `规划要求：规划 ${d.planSteps[0]}-${d.planSteps[1]} 个测试步骤；${d.planCoverage}。`,
    '',
    '下面是机器人「探索摸底」阶段真实走过的动作与到达的画面（这是事实，不是你的猜测）：',
    JSON.stringify(observations, null, 1),
    '',
    '请输出 JSON（不要任何解释文字）：',
    '{',
    '  "inventory": [',
    '    { "name": "入口或内容名称（中文）", "detail": "它下面大概有什么（一句话）" }',
    '  ],',
    '  "steps": [',
    '    {',
    '      "title": "业务语言的动作标题（如：进入专业喂养并确认内容可正常打开）",',
    '      "instruction": "给机器执行的明确指令（如：点击底部导航栏的「专业喂养」，等待下拉菜单展开）",',
    '      "checks": "这一步要确认什么（如：菜单展开且每个条目名称可见）"',
    '    }',
    '  ]',
    '}',
    '',
    '要求：',
    '- inventory 只能来自上面的观察事实，不要编造不存在的入口。',
    '- steps 的 instruction 必须能被机器人直接执行（明确说点哪里、看什么）。',
    '- 不要出现 Planning / Locate / 坐标 / 模型 / 截图 等技术词。',
  ].join('\n');
}

/** 从探索报告里抽出「观察事实」（供规划用） */
function extractObservations(parsed) {
  if (!parsed) return [];
  const out = [];
  for (const action of parsed.actions || []) {
    const raw = String(action.description || '').trim();
    if (!raw) continue;
    out.push({
      action: raw,
      type: action.actionType || null,
      status: action.status,
    });
  }
  return out;
}

/** 规划失败时的降级：直接用探索动作当步骤 */
function fallbackPlan(observations) {
  const inventory = observations.slice(0, 12).map((item) => ({
    name: String(item.action).slice(0, 40),
    detail: '（本次未生成独立内容清单，来自探索阶段的原始动作）',
  }));
  const steps = observations.slice(0, 5).map((item) => ({
    title: String(item.action).slice(0, 40),
    instruction: String(item.action).slice(0, 120),
    checks: '',
  }));
  return { inventory, steps, source: 'fallback' };
}

module.exports = {
  BLIND_TEST_DEPTHS,
  DEFAULT_DEPTH,
  getDepth,
  depthOptions,
  buildExplorationInstruction,
  buildExplorationYaml,
  buildExecutionYaml,
  buildExecutionInstruction,
  buildPlanningPrompt,
  extractObservations,
  fallbackPlan,
};
