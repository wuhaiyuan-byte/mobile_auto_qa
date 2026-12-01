const { spawn } = require('child_process');
const http = require('http');
const https = require('https');
const adb = require('./adb');

function postJsonIpv4(urlStr, headers, bodyObj, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'http:' ? http : https;
    const payload = JSON.stringify(bodyObj);
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: `${u.pathname}${u.search}`,
        method: 'POST',
        family: 4,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)`));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function nowTime() {
  return new Date().toTimeString().slice(0, 8);
}

function normalizeChatEndpoint(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/(v1|v1beta\/openai|compatible-mode\/v1)$/i.test(clean)) {
    return `${clean}/chat/completions`;
  }
  return `${clean}/v1/chat/completions`;
}

function pngToJpegBase64(pngBuffer, maxWidth = 720) {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'png_pipe',
      '-i',
      'pipe:0',
      '-vf',
      `scale='min(${maxWidth},iw)':-2`,
      '-f',
      'mjpeg',
      '-q:v',
      '6',
      'pipe:1',
    ]);
    const chunks = [];
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.on('error', reject);
    ff.on('close', (code) => {
      const buf = Buffer.concat(chunks);
      if (buf.length > 0) resolve(buf.toString('base64'));
      else reject(new Error(`ffmpeg jpeg convert failed (code ${code})`));
    });
    ff.stdin.on('error', () => {});
    ff.stdin.end(pngBuffer);
  });
}

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`模型未返回有效 JSON: ${raw.slice(0, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

async function callVisionModel({ baseUrl, apiKey, modelName, systemPrompt, userPrompt, imageBase64 }) {
  if (!baseUrl) throw new Error('模型 Base URL 未配置，请前往「双模型路由配置」填写');
  if (!apiKey) throw new Error(`模型 ${modelName || ''} 的 API Key 为空，请前往「双模型路由配置」填写`);

  const endpoint = normalizeChatEndpoint(baseUrl);
  const resp = await postJsonIpv4(
    endpoint,
    { Authorization: `Bearer ${apiKey}` },
    {
      model: modelName,
      enable_thinking: false,
      temperature: 0.1,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: userPrompt },
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${imageBase64}` },
            },
          ],
        },
      ],
    },
    45000
  );

  const rawText = resp.text;
  let data = null;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(
      `接口 ${endpoint} 返回了非 JSON 内容 (HTTP ${resp.status}): ${rawText.slice(0, 140)}`
    );
  }

  if (!resp.ok) {
    const errMsg = data?.error?.message || data?.message || rawText.slice(0, 200);
    throw new Error(`模型接口报错 HTTP ${resp.status}: ${errMsg}`);
  }

  const msg = data?.choices?.[0]?.message;
  const content = msg?.content || msg?.reasoning_content || '';
  const tokens = Number(data?.usage?.total_tokens) || 0;
  return { content, tokens, endpoint };
}

function getSlotConfig(modelConfig, role) {
  const def = modelConfig.defaultModel || {};
  if (role === 'INSIGHT' && modelConfig.insight?.enabled) {
    return {
      baseUrl: modelConfig.insight.baseUrl || def.baseUrl,
      apiKey: modelConfig.insight.apiKey || def.apiKey,
      modelName: modelConfig.insight.modelName || def.modelName,
    };
  }
  if (role === 'LOCATE' && modelConfig.locate?.enabled) {
    return {
      baseUrl: modelConfig.locate.baseUrl || def.baseUrl,
      apiKey: modelConfig.locate.apiKey || def.apiKey,
      modelName: modelConfig.locate.modelName || def.modelName,
    };
  }
  return {
    baseUrl: def.baseUrl,
    apiKey: def.apiKey,
    modelName: def.modelName,
  };
}

function mapNormToPixel(val, maxDim) {
  const n = Number(val);
  if (!Number.isFinite(n)) return Math.round(maxDim / 2);
  if (n >= 0 && n <= 1) return Math.round(n * maxDim);
  if (n > 1 && n <= 1000 && maxDim > 1000) return Math.round((n / 1000) * maxDim);
  return Math.max(0, Math.min(maxDim, Math.round(n)));
}

async function runNativeLiveTest(run, suite, modelConfig, deviceSettings, onSaveReport) {
  const startedMs = Date.now();
  const serial = run.deviceSerial;
  const screenW = deviceSettings?.screenWidth || 1080;
  const screenH = deviceSettings?.screenHeight || 2400;
  const stepDelayMs = Number(modelConfig?.options?.stepDelayMs) || 800;

  run.logs.push(`[${nowTime()}] 启动内置原生双模型视觉执行引擎（Node ${process.version}）`);
  run.logs.push(`[${nowTime()}] 目标真机: ${serial} (${screenW}×${screenH})`);
  run.logs.push(
    `[${nowTime()}] 路由 -> INSIGHT(读图): ${run.modelSnapshot.insight} | LOCATE(点击): ${run.modelSnapshot.locate}`
  );

  let totalTokens = 0;
  let passed = 0;
  let failed = 0;

  for (let i = 0; i < run.steps.length; i++) {
    const st = run.steps[i];
    st.status = 'running';
    const stepStart = Date.now();
    run.logs.push(`[${nowTime()}] [Step ${i + 1}/${run.steps.length}] (${st.type}) ${st.content}`);

    try {
      if (st.type === 'runAdbShell') {
        const res = await adb.runShellCommand(serial, st.content);
        if (!res.ok) throw new Error(res.stderr || 'ADB shell 执行失败');
        st.status = 'passed';
        st.tokens = 0;
        st.message = (res.stdout || 'ADB shell 执行成功').trim().slice(0, 160);
        passed++;
      } else if (st.type === 'aiAssert' || st.type === 'aiQuery') {
        const snap = await adb.captureScreenshot(serial);
        if (!snap.ok || !snap.buffer) {
          throw new Error(`真机截屏失败: ${snap.error || '请检查设备是否在线'}`);
        }
        const imageBase64 = await pngToJpegBase64(snap.buffer, 720);
        const slot = getSlotConfig(modelConfig, 'INSIGHT');

        if (st.type === 'aiAssert') {
          const { content, tokens } = await callVisionModel({
            ...slot,
            systemPrompt:
              '你是移动端 UI 自动化测试视觉断言专家。请严格根据截图判断断言是否成立，仅输出合法 JSON：{"passed": true或false, "reason": "简短中文原因"}',
            userPrompt: `请判断以下断言在当前手机截图中是否成立：\n${st.content}`,
            imageBase64,
          });
          totalTokens += tokens;
          st.tokens = tokens;
          const parsed = extractJsonObject(content);
          if (parsed.passed) {
            st.status = 'passed';
            st.message = `断言通过：${parsed.reason || '符合预期'}`;
            passed++;
          } else {
            throw new Error(`断言失败：${parsed.reason || '与预期不符'}`);
          }
        } else {
          const { content, tokens } = await callVisionModel({
            ...slot,
            systemPrompt:
              '你是移动端视觉数据提取专家。请根据截图提取用户要求的信息，仅输出合法 JSON：{"data": 提取结果, "summary": "一句中文总结"}',
            userPrompt: `请从当前截图中提取以下信息：\n${st.content}`,
            imageBase64,
          });
          totalTokens += tokens;
          st.tokens = tokens;
          const parsed = extractJsonObject(content);
          st.status = 'passed';
          st.message = `提取成功：${parsed.summary || JSON.stringify(parsed.data).slice(0, 140)}`;
          passed++;
        }
      } else {
        // Multi-turn Agentic Loop for `ai` steps (handles both single click and complex multi-step goals!)
        const slot = getSlotConfig(modelConfig, 'LOCATE');
        const history = [];
        const maxSubSteps = 10;
        let stepTokens = 0;
        let doneReason = '';

        for (let turn = 1; turn <= maxSubSteps; turn++) {
          const snap = await adb.captureScreenshot(serial);
          if (!snap.ok || !snap.buffer) {
            throw new Error(`真机截屏失败: ${snap.error || '请检查设备是否在线'}`);
          }
          const imageBase64 = await pngToJpegBase64(snap.buffer, 720);

          const { content, tokens } = await callVisionModel({
            ...slot,
            systemPrompt:
              '你是 Android 手机视觉 GUI 自动化测试 Agent。坐标系采用 0~1000 归一化坐标（左上角 0,0，右下角 1000,1000）。\n' +
              '请观察当前截图和已执行历史，决定下一步单一原子操作，仅输出一个合法 JSON，不要输出任何额外文字：\n' +
              '1) 点击：{"action":"tap","x":500,"y":500,"thought":"点击某某按钮"}\n' +
              '2) 滑动：{"action":"swipe","x1":500,"y1":700,"x2":500,"y2":250,"thought":"向上滚动页面"}\n' +
              '3) 点击并输入：{"action":"input","x":500,"y":200,"text":"内容","thought":"输入文本"}\n' +
              '4) 打开微信：{"action":"launch_wechat","thought":"直接拉起微信"}\n' +
              '5) 返回/桌面/等待：{"action":"back"|"home"|"wait","thought":"原因"}\n' +
              '6) 任务已全部完成：{"action":"done","thought":"已完成目标说明"}',
            userPrompt:
              `目标任务：${st.content}\n` +
              `物理分辨率：${screenW}×${screenH}\n` +
              `当前第 ${turn}/${maxSubSteps} 步。已执行历史：\n` +
              (history.length ? history.join('\n') : '（尚未执行任何动作）'),
            imageBase64,
          });

          stepTokens += tokens;
          totalTokens += tokens;
          const act = extractJsonObject(content);

          if (act.action === 'done') {
            doneReason = act.thought || '目标已完成';
            run.logs.push(`[${nowTime()}]   ↳ [子步 ${turn}] DONE: ${doneReason}`);
            break;
          }

          let actionDesc = '';
          if (act.action === 'tap') {
            const px = mapNormToPixel(act.x, screenW);
            const py = mapNormToPixel(act.y, screenH);
            const r = await adb.performDeviceAction(serial, { type: 'tap', x: px, y: py });
            if (!r.ok) throw new Error(r.message);
            actionDesc = `tap(${px},${py}) · ${act.thought || ''}`;
          } else if (act.action === 'swipe') {
            const x1 = mapNormToPixel(act.x1, screenW);
            const y1 = mapNormToPixel(act.y1, screenH);
            const x2 = mapNormToPixel(act.x2, screenW);
            const y2 = mapNormToPixel(act.y2, screenH);
            const r = await adb.performDeviceAction(serial, {
              type: 'swipe',
              x1,
              y1,
              x2,
              y2,
              duration: 320,
            });
            if (!r.ok) throw new Error(r.message);
            actionDesc = `swipe(${x1},${y1}→${x2},${y2}) · ${act.thought || ''}`;
          } else if (act.action === 'input') {
            const px = mapNormToPixel(act.x, screenW);
            const py = mapNormToPixel(act.y, screenH);
            await adb.performDeviceAction(serial, { type: 'tap', x: px, y: py });
            await new Promise((r) => setTimeout(r, 350));
            const safeText = String(act.text || '').replace(/\s+/g, '%s');
            if (safeText) {
              await adb.runShellCommand(serial, `input text "${safeText.replace(/"/g, '')}"`);
            }
            actionDesc = `input(${px},${py}, "${act.text || ''}")`;
          } else if (act.action === 'launch_wechat' || act.action === 'back' || act.action === 'home') {
            await adb.performDeviceAction(serial, { type: act.action });
            actionDesc = `${act.action} · ${act.thought || ''}`;
          } else {
            await new Promise((r) => setTimeout(r, 1000));
            actionDesc = `wait · ${act.thought || ''}`;
          }

          history.push(`${turn}. ${actionDesc}`);
          run.logs.push(`[${nowTime()}]   ↳ [子步 ${turn}] ${actionDesc} (${tokens} tok)`);
          await new Promise((r) => setTimeout(r, stepDelayMs));
        }

        st.tokens = stepTokens;
        st.status = 'passed';
        st.message = doneReason || history[history.length - 1] || '视觉操作已执行';
        passed++;
      }

      st.durationMs = Date.now() - stepStart;
      run.logs.push(
        `[${nowTime()}] [Step ${i + 1}/${run.steps.length}] PASS (${st.durationMs}ms, ${st.tokens} tok) ${st.message}`
      );
      if (i < run.steps.length - 1) {
        await new Promise((r) => setTimeout(r, stepDelayMs));
      }
    } catch (err) {
      st.durationMs = Date.now() - stepStart;
      st.status = 'failed';
      st.message = err.message || String(err);
      failed++;
      run.logs.push(`[${nowTime()}] [Step ${i + 1}/${run.steps.length}] FAIL: ${st.message}`);
      break;
    }
  }

  run.status = failed === 0 ? 'passed' : 'failed';
  run.finishedAt = new Date().toISOString();
  run.durationMs = Date.now() - startedMs;
  run.summary = {
    total: run.steps.length,
    passed,
    failed,
    passRate: run.steps.length ? Math.round((passed / run.steps.length) * 100) : 100,
    estimatedTokens: totalTokens,
  };
  run.logs.push(
    `[${nowTime()}] 测试结束：${passed}/${run.steps.length} 通过，总耗时 ${(run.durationMs / 1000).toFixed(2)}s，总消耗 ${totalTokens} tokens`
  );
  onSaveReport(run);
}

module.exports = { runNativeLiveTest, normalizeChatEndpoint, postJsonIpv4 };
