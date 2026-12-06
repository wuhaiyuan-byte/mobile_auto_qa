import React, { useState } from 'react';
import {
  Save,
  Zap,
  Eye,
  EyeOff,
  Copy,
  Check,
  Download,
  Sliders,
} from 'lucide-react';
import { api } from '../api';
import type { ModelConfig, ModelSlot } from '../types';

interface ModelsPageProps {
  config: ModelConfig;
  onSave: (next: ModelConfig) => Promise<void>;
}

const PRESETS: { id: string; label: string; desc: string; patch: Partial<ModelConfig> }[] = [
  {
    id: 'hybrid-minimax-qwen',
    label: '混搭推荐：MiniMax 读图 + 千问点击',
    desc: 'INSIGHT/PLANNING 用 MiniMax M3.1 Flash，LOCATE 点击定位用 Qwen3-VL-Plus',
    patch: {
      preset: 'hybrid-minimax-qwen',
      defaultModel: {
        baseUrl: 'https://api.minimax.chat/v1',
        apiKey: '',
        modelName: 'MiniMax-M3.1-Flash',
        family: 'openai',
      },
      insight: {
        enabled: true,
        baseUrl: 'https://api.minimax.chat/v1',
        apiKey: '',
        modelName: 'MiniMax-M3.1-Flash',
        family: 'openai',
      },
      locate: {
        enabled: true,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: '',
        modelName: 'qwen3-vl-plus',
        family: 'qwen3-vl',
      },
    },
  },
  {
    id: 'all-qwen3-vl',
    label: '全千问：Qwen3-VL-Plus',
    desc: '阿里云百炼直连，Midscene 官方第一梯队原生适配，配置最简单',
    patch: {
      preset: 'all-qwen3-vl',
      defaultModel: {
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: '',
        modelName: 'qwen3-vl-plus',
        family: 'qwen3-vl',
      },
      insight: {
        enabled: false,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: '',
        modelName: 'qwen3-vl-plus',
        family: 'qwen3-vl',
      },
      locate: {
        enabled: false,
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: '',
        modelName: 'qwen3-vl-plus',
        family: 'qwen3-vl',
      },
    },
  },
  {
    id: 'google-gemini',
    label: 'Google AI Studio · Gemini Flash',
    desc: '支持 Free Tier 免费层，国内环境建议在下方配置代理',
    patch: {
      preset: 'google-gemini',
      defaultModel: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        apiKey: '',
        modelName: 'gemini-2.5-flash',
        family: 'gemini',
      },
      insight: {
        enabled: false,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        apiKey: '',
        modelName: 'gemini-2.5-flash',
        family: 'gemini',
      },
      locate: {
        enabled: false,
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
        apiKey: '',
        modelName: 'gemini-2.5-flash',
        family: 'gemini',
      },
    },
  },
];

export const ModelsPage: React.FC<ModelsPageProps> = ({ config, onSave }) => {
  const [draft, setDraft] = useState<ModelConfig>(config);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [savedSlotKey, setSavedSlotKey] = useState<string | null>(null);
  const [showKeys, setShowKeys] = useState<Record<string, boolean>>({});
  const [pingResult, setPingResult] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [pinging, setPinging] = useState<Record<string, boolean>>({});
  const [envPreview, setEnvPreview] = useState<string>('');
  const [copiedEnv, setCopiedEnv] = useState(false);

  const applyPreset = (presetId: string) => {
    const found = PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setDraft((prev) => ({
      ...prev,
      preset: presetId,
      defaultModel: {
        ...found.patch.defaultModel!,
        apiKey: prev.defaultModel.apiKey,
      },
      insight: {
        ...found.patch.insight!,
        apiKey: prev.insight.apiKey,
      },
      locate: {
        ...found.patch.locate!,
        apiKey: prev.locate.apiKey,
      },
    }));
  };

  const updateSlot = (slotKey: 'defaultModel' | 'insight' | 'locate', patch: Partial<ModelSlot>) => {
    setDraft((prev) => ({
      ...prev,
      [slotKey]: { ...prev[slotKey], ...patch },
    }));
  };

  const handleSave = async (slotKey?: string) => {
    setSaving(true);
    try {
      await onSave(draft);
      setSavedNotice(true);
      if (slotKey) {
        setSavedSlotKey(slotKey);
        setTimeout(() => setSavedSlotKey((cur) => (cur === slotKey ? null : cur)), 2000);
      }
      setTimeout(() => setSavedNotice(false), 2000);
      const envText = await api.getModelEnvText();
      setEnvPreview(envText);
    } finally {
      setSaving(false);
    }
  };

  const handlePing = async (slotKey: 'defaultModel' | 'insight' | 'locate') => {
    setPinging((p) => ({ ...p, [slotKey]: true }));
    try {
      const slot = draft[slotKey];
      const res = await api.testModelConnection({
        baseUrl: slot.baseUrl,
        apiKey: slot.apiKey,
        modelName: slot.modelName,
      });
      setPingResult((r) => ({ ...r, [slotKey]: res }));
    } finally {
      setPinging((p) => ({ ...p, [slotKey]: false }));
    }
  };

  const handleExportEnv = async () => {
    await onSave(draft);
    const text = await api.getModelEnvText();
    setEnvPreview(text);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'midscene.env';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyEnv = async () => {
    const text = envPreview || (await api.getModelEnvText());
    setEnvPreview(text);
    await navigator.clipboard.writeText(text);
    setCopiedEnv(true);
    setTimeout(() => setCopiedEnv(false), 1800);
  };

  const renderSlotCard = (
    slotKey: 'defaultModel' | 'insight' | 'locate',
    title: string,
    roleTag: string,
    subtitle: string,
    toggleable: boolean
  ) => {
    const slot = draft[slotKey];
    const enabled = toggleable ? Boolean(slot.enabled) : true;
    const ping = pingResult[slotKey];

    return (
      <div className="bg-white border border-zinc-200 rounded-lg p-5">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-zinc-100">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-zinc-950">{title}</h3>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-100 border border-zinc-200 text-zinc-700">
                {roleTag}
              </span>
            </div>
            <p className="text-xs text-zinc-500 mt-1">{subtitle}</p>
          </div>
          {toggleable && (
            <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-zinc-700">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => updateSlot(slotKey, { enabled: e.target.checked })}
                className="accent-zinc-950 w-4 h-4"
              />
              独立指定模型
            </label>
          )}
        </div>

        <div className={`mt-4 grid grid-cols-1 md:grid-cols-2 gap-4 ${!enabled ? 'opacity-40 pointer-events-none' : ''}`}>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">Base URL</label>
            <input
              type="text"
              value={slot.baseUrl}
              onChange={(e) => updateSlot(slotKey, { baseUrl: e.target.value })}
              className="w-full px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
              placeholder="https://api.example.com/v1"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">API Key</label>
            <div className="relative">
              <input
                type={showKeys[slotKey] ? 'text' : 'password'}
                value={slot.apiKey}
                onChange={(e) => updateSlot(slotKey, { apiKey: e.target.value })}
                className="w-full px-3 py-2 pr-9 text-xs font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
                placeholder="sk-..."
              />
              <button
                type="button"
                onClick={() => setShowKeys((s) => ({ ...s, [slotKey]: !s[slotKey] }))}
                className="absolute right-2.5 top-2.5 text-zinc-400 hover:text-zinc-800"
              >
                {showKeys[slotKey] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">模型名称 (Model Name)</label>
            <input
              type="text"
              value={slot.modelName}
              onChange={(e) => updateSlot(slotKey, { modelName: e.target.value })}
              className="w-full px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              协议适配器 (MIDSCENE_MODEL_FAMILY)
            </label>
            <select
              value={slot.family}
              onChange={(e) => updateSlot(slotKey, { family: e.target.value })}
              className="w-full px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md bg-white focus:outline-none focus:border-zinc-950"
            >
              <option value="">（默认）通用 OpenAI 兼容 · 纯文本模型</option>
              <option value="qwen3-vl">qwen3-vl（千问3 视觉 · OpenAI 兼容 · 定位输出 bbox）</option>
              <option value="qwen2.5-vl">qwen2.5-vl（千问2.5 视觉 · OpenAI 兼容）</option>
              <option value="qwen3">qwen3（千问3 纯文本 · OpenAI 兼容）</option>
              <option value="qwen4">qwen4（千问4 纯文本）</option>
              <option value="gemini">gemini（Google AI Studio）</option>
              <option value="doubao-vision">doubao-vision（豆包视觉）</option>
              <option value="doubao-seed">doubao-seed（豆包 Seed）</option>
              <option value="deepseek">deepseek（DeepSeek · OpenAI 兼容）</option>
              <option value="kimi">kimi（月之暗面 · OpenAI 兼容）</option>
              <option value="glm-v">glm-v（智谱视觉）</option>
              <option value="tencent-hy">tencent-hy（腾讯混元 · OpenAI 兼容）</option>
              <option value="gpt-5">gpt-5（OpenAI）</option>
              <option value="gpt-6">gpt-6（OpenAI）</option>
              <option value="xiaomi-mimo">xiaomi-mimo（小米 MiMo · OpenAI 兼容）</option>
              <option value="vlm-ui-tars">vlm-ui-tars（UI-TARS 专精定位）</option>
            </select>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!enabled || pinging[slotKey]}
              onClick={() => handlePing(slotKey)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-300 text-xs font-medium text-zinc-700 hover:border-zinc-950 hover:text-zinc-950 disabled:opacity-40"
            >
              <Zap className="w-3.5 h-3.5" />
              {pinging[slotKey] ? '检测连通性...' : '测试接口连通'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSave(slotKey)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
            >
              {savedSlotKey === slotKey ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
              {savedSlotKey === slotKey ? '已保存' : '保存'}
            </button>
          </div>
          {ping && (
            <span
              className={`text-xs font-mono truncate ${
                ping.ok ? 'text-zinc-950 font-medium' : 'text-zinc-500'
              }`}
            >
              {ping.ok ? '✓ ' : '✗ '}
              {ping.message}
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950">
            双模型路由与参数配置
          </h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            按 Midscene 角色拆分模型：读图校验（Insight）与精准点击（Locate）独立路由，修改后点击保存生效。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleExportEnv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-700 hover:border-zinc-950"
          >
            <Download className="w-3.5 h-3.5" />
            导出 .env
          </button>
          <button
            onClick={() => handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800 disabled:opacity-50"
          >
            {savedNotice ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
            {savedNotice ? '已保存' : saving ? '保存中...' : '保存全部配置'}
          </button>
        </div>
      </div>

      {/* Presets */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {PRESETS.map((p) => {
          const active = draft.preset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`text-left p-4 rounded-lg border transition-colors ${
                active
                  ? 'border-zinc-950 bg-zinc-950 text-white'
                  : 'border-zinc-200 bg-white hover:border-zinc-500'
              }`}
            >
              <div className="text-xs font-semibold">{p.label}</div>
              <div className={`text-[11px] mt-1.5 leading-relaxed ${active ? 'text-zinc-300' : 'text-zinc-500'}`}>
                {p.desc}
              </div>
            </button>
          );
        })}
      </div>

      {/* 3 Role Cards */}
      <div className="space-y-4">
        {renderSlotCard(
          'defaultModel',
          '默认 / 规划模型',
          'DEFAULT & PLANNING',
          '负责整体流程规划（aiAct），也是未开启独立角色时的兜底模型。',
          false
        )}
        {renderSlotCard(
          'insight',
          '读图与断言模型',
          'INSIGHT',
          '负责看图理解页面状态、执行 aiAssert 视觉断言与 aiQuery 数据提取（推荐 MiniMax M3.1 Flash）。',
          true
        )}
        {renderSlotCard(
          'locate',
          '点击定位模型',
          'LOCATE / GROUNDING',
          '专门负责计算按钮的像素级 (x, y) 点击坐标（强烈推荐原生适配的 Qwen3-VL-Plus）。',
          true
        )}
      </div>

      {/* Runtime Options & .env Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-zinc-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-950">
              <Sliders className="w-4 h-4" />
              运行优化与网络代理
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSave('options')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-zinc-950 text-white text-[11px] font-medium hover:bg-zinc-800 disabled:opacity-50"
            >
              {savedSlotKey === 'options' ? <Check className="w-3 h-3" /> : <Save className="w-3 h-3" />}
              {savedSlotKey === 'options' ? '已保存' : '保存'}
            </button>
          </div>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.options.deepThink !== false}
              onChange={(e) =>
                setDraft((p) => ({ ...p, options: { ...p.options, deepThink: e.target.checked } }))
              }
              className="mt-0.5 accent-zinc-950 w-4 h-4"
            />
            <div>
              <div className="text-xs font-medium text-zinc-900">启用深度规划思考 (deepThink · 推荐开启)</div>
              <div className="text-[11px] text-zinc-500">
                对齐官方 Playground 规划精度，遇到意外弹窗或遮罩时更擅长自我纠错与绕过。
              </div>
            </div>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.options.enableCache}
              onChange={(e) =>
                setDraft((p) => ({ ...p, options: { ...p.options, enableCache: e.target.checked } }))
              }
              className="mt-0.5 accent-zinc-950 w-4 h-4"
            />
            <div>
              <div className="text-xs font-medium text-zinc-900">启用 Midscene 定位缓存 (默认关闭)</div>
              <div className="text-[11px] text-zinc-500">
                小程序弹窗/动态页面多时建议关闭以保证最高精度；仅固定静态页面回归时按需开启。
              </div>
            </div>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.options.debugAiProfile}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  options: { ...p.options, debugAiProfile: e.target.checked },
                }))
              }
              className="mt-0.5 accent-zinc-950 w-4 h-4"
            />
            <div>
              <div className="text-xs font-medium text-zinc-900">开启模型耗时与 Token 诊断日志</div>
              <div className="text-[11px] text-zinc-500">
                自动注入 MIDSCENE_DEBUG_AI_PROFILE=1，在日志中打印每个角色调用详情。
              </div>
            </div>
          </label>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-[11px] font-medium text-zinc-600">
                送进模型的截图缩放（提速）
              </label>
              <span className="text-[11px] font-mono text-zinc-900">
                {draft.options.screenshotShrinkFactor || 1}×
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={3}
              step={1}
              value={draft.options.screenshotShrinkFactor || 1}
              onChange={(e) =>
                setDraft((p) => ({
                  ...p,
                  options: {
                    ...p.options,
                    screenshotShrinkFactor: Number(e.target.value) || 1,
                  },
                }))
              }
              className="w-full accent-zinc-950"
            />
            <div className="text-[11px] text-zinc-500 mt-1 leading-relaxed">
              视觉 token 数与图片面积成正比，缩一半宽高 → token 少 4 倍 → 模型快约
              <strong className="text-zinc-700">2.3 倍</strong>（实测 1080px 1558ms → 540px
              668ms）。
              <br />
              <strong className="text-amber-700">代价：</strong>
              定位精度下降 —— 实测同一个 7 步计划，1× 时 7/7 全过，2× 时第 1 步就失败
              （要定位「搜索框」这种小控件）。
              建议只在「快速冒烟」时用 2×，精细验证保持 1×。
            </div>
            <div className="text-[11px] text-zinc-500 mt-2 leading-relaxed border-t border-zinc-100 pt-2">
              <strong className="text-zinc-700">关于模型选择：</strong>
              实测该网关下<b>规划槽位与定位槽位用的是两个不同的 key，模型权限互不重叠</b>
              （规划 key 只有 MiniMax-M3.1-Flash 可用；定位 key 有 qwen3-vl-plus /
              qwen3.8-max / kimi-k3 / deepseek-flash）。
              换不了 —— 规划 key 调 qwen3-vl-plus 会 403。
              而 qwen3-vl-plus 是其中<b>最快的可用视觉模型</b>（平均 1637ms，
              deepseek-flash 虽快但不支持视觉），所以当前配置已是最优。
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-600 mb-1">
              HTTP / HTTPS 代理（可选，访问 Google AI Studio 时填写）
            </label>
            <input
              type="text"
              value={draft.options.httpsProxy}
              onChange={(e) =>
                setDraft((p) => ({ ...p, options: { ...p.options, httpsProxy: e.target.value } }))
              }
              placeholder="http://127.0.0.1:7890"
              className="w-full px-3 py-2 text-xs font-mono border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
            />
          </div>
        </div>

        <div className="lg:col-span-6 bg-zinc-950 text-zinc-100 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-mono text-zinc-400">.env 环境变量预览</span>
            <button
              onClick={handleCopyEnv}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-zinc-800 text-zinc-200 text-[11px] hover:bg-zinc-700"
            >
              {copiedEnv ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copiedEnv ? '已复制' : '复制配置'}
            </button>
          </div>
          <pre className="flex-1 text-[11px] font-mono text-zinc-300 overflow-auto whitespace-pre-wrap leading-relaxed">
            {envPreview ||
              `MIDSCENE_MODEL_NAME="${draft.defaultModel.modelName}"\nMIDSCENE_MODEL_FAMILY="${draft.defaultModel.family}"\n${
                draft.insight.enabled
                  ? `MIDSCENE_INSIGHT_MODEL_NAME="${draft.insight.modelName}"\n`
                  : ''
              }${
                draft.locate.enabled
                  ? `MIDSCENE_LOCATE_MODEL_NAME="${draft.locate.modelName}"\nMIDSCENE_LOCATE_MODEL_FAMILY="${draft.locate.family}"\n`
                  : ''
              }点击“保存配置”或“复制配置”生成完整 .env 文件`}
          </pre>
        </div>
      </div>
    </div>
  );
};
