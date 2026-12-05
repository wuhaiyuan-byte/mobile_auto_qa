/**
 * Midscene 子进程的环境变量构造（服务端与本地 A/B 测试共用，保证两边行为一致）。
 */
const fs = require('fs');
const path = require('path');

function normalizeBaseUrlForMidscene(baseUrl) {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/chat\/completions$/i.test(clean)) return clean.replace(/\/chat\/completions$/i, '');
  if (/\/(v1|v1beta\/openai|compatible-mode\/v1)$/i.test(clean)) return clean;
  return `${clean}/v1`;
}

/**
 * 走本机 IPv4 代理，避免 Node 22 undici 访问外部网关时 IPv6 超时。
 */
function buildProxyBaseUrl(realBaseUrl, port) {
  const normalized = normalizeBaseUrlForMidscene(realBaseUrl);
  if (!normalized) return '';
  const encoded = Buffer.from(normalized, 'utf8').toString('base64url');
  return `http://127.0.0.1:${port}/api/llm-proxy/${encoded}`;
}

function buildEnvObject(modelConfig, options = {}) {
  const port = Number(options.port) || 3080;
  const adbBin = options.adbBin || '';
  const node22Bin = options.node22Bin || '';
  const env = { ...process.env };
  const d = modelConfig?.defaultModel || {};
  if (d.baseUrl) env.MIDSCENE_MODEL_BASE_URL = buildProxyBaseUrl(d.baseUrl, port);
  if (d.apiKey) env.MIDSCENE_MODEL_API_KEY = d.apiKey;
  if (d.modelName) env.MIDSCENE_MODEL_NAME = d.modelName;
  if (d.family) env.MIDSCENE_MODEL_FAMILY = d.family;

  if (modelConfig?.insight?.enabled) {
    const i = modelConfig.insight;
    env.MIDSCENE_INSIGHT_MODEL_BASE_URL = buildProxyBaseUrl(i.baseUrl || d.baseUrl || '', port);
    env.MIDSCENE_INSIGHT_MODEL_API_KEY = i.apiKey || d.apiKey || '';
    env.MIDSCENE_INSIGHT_MODEL_NAME = i.modelName || d.modelName || '';
    env.MIDSCENE_INSIGHT_MODEL_FAMILY = i.family || 'openai';
  }

  if (modelConfig?.locate?.enabled) {
    const l = modelConfig.locate;
    env.MIDSCENE_LOCATE_MODEL_BASE_URL = buildProxyBaseUrl(l.baseUrl || '', port);
    env.MIDSCENE_LOCATE_MODEL_API_KEY = l.apiKey || '';
    env.MIDSCENE_LOCATE_MODEL_NAME = l.modelName || '';
    env.MIDSCENE_LOCATE_MODEL_FAMILY = l.family || 'qwen3-vl';
  }

  if (modelConfig?.options?.debugAiProfile) {
    env.MIDSCENE_DEBUG_AI_PROFILE = '1';
  }
  if (modelConfig?.options?.httpsProxy) {
    env.HTTPS_PROXY = modelConfig.options.httpsProxy;
    env.HTTP_PROXY = modelConfig.options.httpsProxy;
  }

  // 强制 Node 22 子进程优先用 IPv4 解析
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ? env.NODE_OPTIONS + ' ' : ''}--dns-result-order=ipv4first`;

  // 模型调用超时：Midscene 默认没有超时（OpenAI SDK 默认 10 分钟），
  // 遇到思考量大的模型就会长时间挂住，整个任务卡死。
  const modelTimeout = Math.max(30, Number(options.modelTimeoutMs) || 120) * 1000;
  for (const key of [
    'MIDSCENE_MODEL_TIMEOUT',
    'MIDSCENE_PLANNING_MODEL_TIMEOUT',
    'MIDSCENE_INSIGHT_MODEL_TIMEOUT',
    'MIDSCENE_LOCATE_MODEL_TIMEOUT',
  ]) {
    env[key] = String(modelTimeout);
  }

  const pathParts = [];
  if (node22Bin && fs.existsSync(node22Bin)) pathParts.push(node22Bin);
  if (adbBin && adbBin !== 'adb') {
    env.MIDSCENE_ADB_PATH = adbBin;
    pathParts.push(path.dirname(adbBin));
  }
  if (pathParts.length) {
    env.PATH = `${pathParts.join(':')}:${env.PATH || ''}`;
  }

  return env;
}

module.exports = { buildEnvObject, buildProxyBaseUrl, normalizeBaseUrlForMidscene };
