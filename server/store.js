const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const DEFAULT_STORE = {
  savedDevices: [
    {
      id: 'demo-android-01',
      name: '虚拟演示机 · Pixel 8 (Demo)',
      serial: 'DEMO-ANDROID-001',
      mode: 'demo',
      ip: '192.168.1.108',
      port: 5555,
      note: '内置离线演示设备，无需连接实体手机即可体验完整流程与报告导出',
      createdAt: new Date().toISOString(),
    },
  ],
  modelConfig: {
    preset: 'hybrid-minimax-qwen',
    defaultModel: {
      baseUrl: 'https://api.minimax.chat/v1',
      apiKey: '',
      modelName: 'MiniMax-M3.1-Flash',
      // 注意：Midscene 没有 'openai' 这个 family（详见 server/modelFamilies.js）
      family: 'qwen3-vl',
    },
    insight: {
      enabled: true,
      baseUrl: 'https://api.minimax.chat/v1',
      apiKey: '',
      modelName: 'MiniMax-M3.1-Flash',
      // 注意：Midscene 没有 'openai' 这个 family（详见 server/modelFamilies.js）
      family: 'qwen3-vl',
    },
    locate: {
      enabled: true,
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: '',
      modelName: 'qwen3-vl-plus',
      family: 'qwen3-vl',
    },
    options: {
      enableCache: false,
      deepThink: true,
      replanningCycleLimit: 30,
      debugAiProfile: true,
      httpsProxy: '',
      stepDelayMs: 800,
      // 送进模型的截图缩放因子（1 = 不缩，2 = 宽高减半）。
      // 实测视觉 token 与图片面积成正比：缩一半 → token 少 4 倍 → 模型快 ~2.3 倍。
      screenshotShrinkFactor: 1,
    },
  },
  suites: [
    {
      id: 'suite-ecom-checkout',
      name: '电商小程序 · 核心下单回归',
      miniAppName: '示例商城小程序',
      description: '验证微信下拉进入小程序、搜索商品、查看详情、加入购物车及价格校验的完整黑盒链路。',
      updatedAt: new Date().toISOString(),
      steps: [
        {
          id: 'st-1',
          type: 'runAdbShell',
          content: 'am start -n com.tencent.mm/.ui.LauncherUI',
          note: '0 Token：通过 ADB 直接拉起微信首页',
        },
        {
          id: 'st-2',
          type: 'ai',
          content: '在微信首页向下滑动，找到并点击「示例商城小程序」图标进入',
          note: 'Locate 模型定位小程序入口',
        },
        {
          id: 'st-3',
          type: 'aiAssert',
          content: '小程序首页正常加载，顶部 Banner 与推荐商品列表可见，且没有白屏或系统报错弹窗',
          note: 'Insight 模型执行首页健康断言',
        },
        {
          id: 'st-4',
          type: 'ai',
          content: '点击顶部搜索框，输入“拿铁咖啡”并点击键盘搜索按钮',
          note: '搜索交互测试',
        },
        {
          id: 'st-5',
          type: 'aiQuery',
          content: '提取搜索结果列表中第一个商品的名称和显示价格',
          note: '结构化数据提取',
        },
        {
          id: 'st-6',
          type: 'ai',
          content: '点击第一个商品卡片进入详情页，点击底部“加入购物车”按钮',
          note: '加购链路验证',
        },
        {
          id: 'st-7',
          type: 'aiAssert',
          content: '页面出现“已加入购物车”轻提示，或购物车角标数量变为 1 以上',
          note: '验证加购状态反馈',
        },
      ],
    },
    {
      id: 'suite-smoke-patrol',
      name: '通用小程序 · 底部 Tab 巡检防白屏',
      miniAppName: '示例服务小程序',
      description: '发版前快速遍历全部一级 Tab，排查白屏、接口异常弹窗、图片裂图与布局错位。',
      updatedAt: new Date().toISOString(),
      steps: [
        {
          id: 'sm-1',
          type: 'ai',
          content: '打开目标小程序并等待首页骨架屏消失',
          note: '首屏加载',
        },
        {
          id: 'sm-2',
          type: 'aiAssert',
          content: '首页核心内容渲染完整，无空白区域、无报错 Toast',
          note: '首页巡检',
        },
        {
          id: 'sm-3',
          type: 'ai',
          content: '点击底部导航栏第二个 Tab（分类/服务）并向下滚动一屏',
          note: 'Tab 2 切换',
        },
        {
          id: 'sm-4',
          type: 'aiAssert',
          content: '列表项文字清晰、无重叠排版错乱、无加载失败占位图',
          note: 'Tab 2 巡检',
        },
        {
          id: 'sm-5',
          type: 'ai',
          content: '点击底部导航栏最后一个 Tab（我的），检查个人中心入口',
          note: '个人中心巡检',
        },
      ],
    },
  ],
  reports: [
    {
      id: 'rep-sample-001',
      suiteId: 'suite-ecom-checkout',
      suiteName: '电商小程序 · 核心下单回归',
      miniAppName: '示例商城小程序',
      deviceSerial: 'DEMO-ANDROID-001',
      deviceName: '虚拟演示机 · Pixel 8 (Demo)',
      executionMode: 'demo',
      status: 'passed',
      startedAt: new Date(Date.now() - 1000 * 60 * 35).toISOString(),
      finishedAt: new Date(Date.now() - 1000 * 60 * 34 - 42000).toISOString(),
      durationMs: 18420,
      modelSnapshot: {
        planning: 'MiniMax-M3.1-Flash',
        insight: 'MiniMax-M3.1-Flash',
        locate: 'qwen3-vl-plus',
        cacheEnabled: true,
      },
      summary: {
        total: 7,
        passed: 7,
        failed: 0,
        passRate: 100,
        estimatedTokens: 11240,
      },
      steps: [
        {
          id: 'st-1',
          index: 1,
          type: 'runAdbShell',
          content: 'am start -n com.tencent.mm/.ui.LauncherUI',
          status: 'passed',
          durationMs: 620,
          roleUsed: 'ADB (0 Token)',
          modelUsed: 'adb-shell',
          tokens: 0,
          message: 'Activity started successfully',
        },
        {
          id: 'st-2',
          index: 2,
          type: 'ai',
          content: '在微信首页向下滑动，找到并点击「示例商城小程序」图标进入',
          status: 'passed',
          durationMs: 3120,
          roleUsed: 'LOCATE',
          modelUsed: 'qwen3-vl-plus',
          tokens: 2150,
          message: '定位坐标 (342, 488)，点击进入小程序成功',
        },
        {
          id: 'st-3',
          index: 3,
          type: 'aiAssert',
          content: '小程序首页正常加载，顶部 Banner 与推荐商品列表可见，且没有白屏或系统报错弹窗',
          status: 'passed',
          durationMs: 2450,
          roleUsed: 'INSIGHT',
          modelUsed: 'MiniMax-M3.1-Flash',
          tokens: 1890,
          message: '断言通过：Banner 与 4 个推荐商品卡片均已渲染，无报错弹窗',
        },
        {
          id: 'st-4',
          index: 4,
          type: 'ai',
          content: '点击顶部搜索框，输入“拿铁咖啡”并点击键盘搜索按钮',
          status: 'passed',
          durationMs: 3480,
          roleUsed: 'LOCATE',
          modelUsed: 'qwen3-vl-plus',
          tokens: 2340,
          message: '输入文本“拿铁咖啡”并触发搜索',
        },
        {
          id: 'st-5',
          index: 5,
          type: 'aiQuery',
          content: '提取搜索结果列表中第一个商品的名称和显示价格',
          status: 'passed',
          durationMs: 2210,
          roleUsed: 'INSIGHT',
          modelUsed: 'MiniMax-M3.1-Flash',
          tokens: 1620,
          message: '提取结果：{ "title": "冰生椰拿铁 480ml", "price": "¥19.9" }',
        },
        {
          id: 'st-6',
          index: 6,
          type: 'ai',
          content: '点击第一个商品卡片进入详情页，点击底部“加入购物车”按钮',
          status: 'passed',
          durationMs: 4120,
          roleUsed: 'LOCATE',
          modelUsed: 'qwen3-vl-plus',
          tokens: 1980,
          message: '进入详情页并点击坐标 (690, 2240)「加入购物车」',
        },
        {
          id: 'st-7',
          index: 7,
          type: 'aiAssert',
          content: '页面出现“已加入购物车”轻提示，或购物车角标数量变为 1 以上',
          status: 'passed',
          durationMs: 2420,
          roleUsed: 'INSIGHT',
          modelUsed: 'MiniMax-M3.1-Flash',
          tokens: 1260,
          message: '断言通过：底部购物车角标显示为 1',
        },
      ],
      logs: [
        '[14:25:01] 初始化测试任务: 电商小程序 · 核心下单回归',
        '[14:25:01] 目标设备: DEMO-ANDROID-001 (demo)',
        '[14:25:01] 模型路由 -> PLANNING/INSIGHT: MiniMax-M3.1-Flash | LOCATE: qwen3-vl-plus',
        '[14:25:02] [Step 1/7] ADB 执行拉起微信完成 (620ms)',
        '[14:25:05] [Step 2/7] Qwen3-VL 定位坐标 (342, 488) 并点击完成 (3120ms)',
        '[14:25:07] [Step 3/7] MiniMax-M3.1-Flash 断言通过 (2450ms)',
        '[14:25:11] [Step 4/7] 搜索“拿铁咖啡”完成 (3480ms)',
        '[14:25:13] [Step 5/7] 数据提取完成: 冰生椰拿铁 480ml / ¥19.9 (2210ms)',
        '[14:25:17] [Step 6/7] 点击加入购物车完成 (4120ms)',
        '[14:25:19] [Step 7/7] 最终断言通过 (2420ms)',
        '[14:25:19] 测试完成：7/7 通过，总耗时 18.42s',
      ],
    },
  ],
};

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify(DEFAULT_STORE, null, 2), 'utf8');
  }
}

function readStore() {
  ensureStore();
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    return JSON.parse(raw);
  } catch {
    fs.writeFileSync(STORE_PATH, JSON.stringify(DEFAULT_STORE, null, 2), 'utf8');
    return JSON.parse(JSON.stringify(DEFAULT_STORE));
  }
}

function writeStore(data) {
  ensureStore();
  const tmpPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, STORE_PATH);
}

module.exports = { readStore, writeStore };
