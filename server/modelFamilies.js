/**
 * Midscene 支持的模型家族（family）白名单。
 *
 * 来源：@midscene/shared/dist/lib/env/types.js 的 MODEL_FAMILY_VALUES（v1.18.3）。
 *
 * ⚠️ 重要：`family` 不是「接口协议类型」，而是 Midscene 内部的**适配器标签**，
 * 决定三件事：
 *   1) 请求参数（enable_thinking / temperature 等）
 *   2) 响应解析（content 空时是否回退读 reasoning_content）
 *   3) locate 结果的坐标格式（bbox / point / 归一化方式）
 *
 * 传图始终走 OpenAI 兼容的 image_url，所以「网关是 OpenAI 兼容」并不意味着 family 要填 openai
 * —— Midscene 1.18.3 根本没有 openai 这个 family，填了会在启动时直接失败：
 *   Error: Invalid MIDSCENE_MODEL_FAMILY value: openai.
 */

/** Midscene 1.18.3 支持的 family */
const MIDSCENE_MODEL_FAMILIES = [
  'qwen3-vl',
  'qwen2.5-vl',
  'qwen3',
  'qwen3.5',
  'qwen3.6',
  'qwen4',
  'qwen',
  'gemini',
  'doubao-vision',
  'doubao-seed',
  'glm-v',
  'auto-glm',
  'auto-glm-multilingual',
  'deepseek',
  'kimi',
  'kimi3',
  'tencent-hy',
  'xiaomi-mimo',
  'gpt-5',
  'gpt-6',
  'jev',
  'ant-ling',
  'step',
  'vlm-ui-tars',
  'vlm-ui-tars-doubao',
  'vlm-ui-tars-doubao-1.5',
];

/** 展示用的中文说明（前端下拉用） */
const MIDSCENE_MODEL_FAMILY_LABELS = {
  'qwen3-vl': 'qwen3-vl（千问3 视觉 · OpenAI 兼容 · 定位输出 bbox）',
  'qwen2.5-vl': 'qwen2.5-vl（千问2.5 视觉 · OpenAI 兼容）',
  qwen3: 'qwen3（千问3 纯文本 · OpenAI 兼容）',
  'qwen3.5': 'qwen3.5（千问3.5 纯文本）',
  'qwen3.6': 'qwen3.6（千问3.6 纯文本）',
  qwen4: 'qwen4（千问4 纯文本）',
  qwen: 'qwen（千问通用纯文本）',
  gemini: 'gemini（Google AI Studio）',
  'doubao-vision': 'doubao-vision（豆包视觉）',
  'doubao-seed': 'doubao-seed（豆包 Seed）',
  'glm-v': 'glm-v（智谱视觉）',
  'auto-glm': 'auto-glm（智谱自动）',
  'auto-glm-multilingual': 'auto-glm-multilingual（智谱多模态）',
  deepseek: 'deepseek（DeepSeek · OpenAI 兼容）',
  kimi: 'kimi（月之暗面 · OpenAI 兼容）',
  kimi3: 'kimi3（月之暗面 3）',
  'tencent-hy': 'tencent-hy（腾讯混元 · OpenAI 兼容）',
  'xiaomi-mimo': 'xiaomi-mimo（小米 MiMo · OpenAI 兼容）',
  'gpt-5': 'gpt-5（OpenAI · 兼容）',
  'gpt-6': 'gpt-6（OpenAI · 兼容）',
  jev: 'jev（阶跃星辰）',
  'ant-ling': 'ant-ling（蚂蚁灵光）',
  step: 'step（阶跃星辰 Step）',
  'vlm-ui-tars': 'vlm-ui-tars（UI-TARS 专精定位）',
  'vlm-ui-tars-doubao': 'vlm-ui-tars-doubao（UI-TARS 豆包版）',
  'vlm-ui-tars-doubao-1.5': 'vlm-ui-tars-doubao-1.5（UI-TARS 豆包 1.5）',
};

function isValidModelFamily(family) {
  if (family === undefined || family === null || family === '') return true; // 留空 = 通用 OpenAI 兼容 adapter
  return MIDSCENE_MODEL_FAMILIES.includes(String(family));
}

module.exports = {
  MIDSCENE_MODEL_FAMILIES,
  MIDSCENE_MODEL_FAMILY_LABELS,
  isValidModelFamily,
};
