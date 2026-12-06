import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileCode2,
  FileText,
  Printer,
  Trash2,
  Search,
  CheckCircle2,
  XCircle,
  ExternalLink,
  Images,
  List,
  GitBranch,
  FileSpreadsheet,
  Maximize2,
  Minimize2,
  Sparkles,
  AlertTriangle,
  Lightbulb,
  Clock,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { api } from '../api';
import type { ReportFlow, TestReport } from '../types';

/** 慢加载判定阈值（毫秒）：与后端一致，产品确认 2s */
const SLOW_LOAD_MS = 2000;

/** 应用地图尺寸常量（与 SVG 连线几何保持一致） */
const MAP_COLS = 6;
const MAP_CARD_W = 120;
const MAP_CARD_H = 302;
const MAP_GAP_X = 56;
const MAP_GAP_Y = 64;
const MAP_PAD = 32;

interface ReportsPageProps {
  reports: TestReport[];
  selectedReportId: string | null;
  onSelectReport: (id: string) => void;
  onRefresh: () => Promise<void>;
}

export const ReportsPage: React.FC<ReportsPageProps> = ({
  reports,
  selectedReportId,
  onSelectReport,
  onRefresh,
}) => {
  const [query, setQuery] = useState('');
  const [reportTab, setReportTab] = useState<'flow' | 'replay' | 'detail' | 'excel'>('flow');
  const [hideList, setHideList] = useState(false);
  const [reportFlow, setReportFlow] = useState<ReportFlow | null>(null);
  const [flowLoading, setFlowLoading] = useState(false);
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticError, setSemanticError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [selectedScreen, setSelectedScreen] = useState(0);
  const [mapZoom, setMapZoom] = useState(1);
  const [mapOffset, setMapOffset] = useState({ x: 24, y: 24 });
  const [mapDragging, setMapDragging] = useState(false);
  const mapRef = useRef<HTMLDivElement>(null);
  const fullscreenRef = useRef<HTMLDivElement>(null);
  const dragOrigin = useRef({ x: 0, y: 0 });
  const filtered = reports.filter(
    (r) =>
      r.suiteName.toLowerCase().includes(query.toLowerCase()) ||
      r.deviceSerial.toLowerCase().includes(query.toLowerCase()) ||
      r.id.toLowerCase().includes(query.toLowerCase())
  );

  const active =
    reports.find((r) => r.id === selectedReportId) || filtered[0] || reports[0] || null;

  useEffect(() => {
    if (!selectedReportId && reports[0]) {
      onSelectReport(reports[0].id);
    }
  }, [selectedReportId, reports, onSelectReport]);

  useEffect(() => {
    let cancelled = false;
    const reportUrl = active?.midsceneReportUrl;
    if (!reportUrl) {
      setReportFlow(null);
      return;
    }

    const filename = reportUrl.split('/').pop();
    if (!filename) return;
    setFlowLoading(true);
    setSemanticError(null);
    api
      .getReportFlow(decodeURIComponent(filename))
      .then((flow) => {
        if (!cancelled) {
          setReportFlow(flow);
          setSelectedScreen(0);
        }
      })
      .catch(() => {
        if (!cancelled) setReportFlow(null);
      })
      .finally(() => {
        if (!cancelled) setFlowLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active?.id, active?.midsceneReportUrl]);

  const requestSemanticSummaries = async (force = false) => {
    const reportUrl = active?.midsceneReportUrl;
    if (!reportUrl) return;
    const filename = reportUrl.split('/').pop();
    if (!filename) return;
    setSemanticLoading(true);
    setSemanticError(null);
    try {
      const result = await api.getReportSemantics(decodeURIComponent(filename), force);
      if (result?.error) {
        setSemanticError(result.error);
        return;
      }
      setSemanticError(result?.warning || null);
      const flow = await api.getReportFlow(decodeURIComponent(filename));
      setReportFlow(flow);
    } catch (error) {
      setSemanticError(error instanceof Error ? error.message : '业务动作整理失败');
    } finally {
      setSemanticLoading(false);
    }
  };

  // ==================== 应用地图布局 ====================
  const screens = reportFlow?.screens || [];
  const steps = reportFlow?.steps || [];

  const mapLayout = useMemo(() => {
    const rows = Math.max(1, Math.ceil(screens.length / MAP_COLS));
    const positions = screens.map((_, index) => {
      const row = Math.floor(index / MAP_COLS);
      const inRow = index % MAP_COLS;
      // 蛇形排布：奇数行从右往左，保证换行连线始终是竖直直线
      const col = row % 2 === 0 ? inRow : MAP_COLS - 1 - inRow;
      return {
        x: MAP_PAD + col * (MAP_CARD_W + MAP_GAP_X),
        y: MAP_PAD + row * (MAP_CARD_H + MAP_GAP_Y),
        row,
        col,
      };
    });
    return {
      positions,
      width: MAP_PAD * 2 + MAP_COLS * MAP_CARD_W + (MAP_COLS - 1) * MAP_GAP_X,
      height: MAP_PAD * 2 + rows * MAP_CARD_H + Math.max(0, rows - 1) * MAP_GAP_Y,
    };
  }, [screens.length]);

  const edgeGeometry = (from: number, to: number) => {
    const a = mapLayout.positions[from];
    const b = mapLayout.positions[to];
    if (!a || !b) return null;
    if (a.row === b.row) {
      const y = a.y + MAP_CARD_H / 2;
      const left = a.x < b.x ? a : b;
      const right = a.x < b.x ? b : a;
      return { x1: left.x + MAP_CARD_W, y1: y, x2: right.x, y2: y };
    }
    const down = b.y > a.y;
    return {
      x1: a.x + MAP_CARD_W / 2,
      y1: down ? a.y + MAP_CARD_H : a.y,
      x2: b.x + MAP_CARD_W / 2,
      y2: down ? b.y : b.y + MAP_CARD_H,
    };
  };

  const fitMap = useCallback(() => {
    const el = mapRef.current;
    if (!el || !mapLayout.width || !mapLayout.height) return;
    const scale = Math.min(el.clientWidth / mapLayout.width, el.clientHeight / mapLayout.height, 1);
    const zoom = Math.max(0.25, Number(scale.toFixed(3)));
    setMapZoom(zoom);
    setMapOffset({
      x: Math.max(16, (el.clientWidth - mapLayout.width * zoom) / 2),
      y: Math.max(16, (el.clientHeight - mapLayout.height * zoom) / 2),
    });
  }, [mapLayout]);

  // 报告加载完成后默认展示完整地图全景
  useEffect(() => {
    if (!reportFlow?.screens.length) return;
    const timer = window.setTimeout(() => fitMap(), 60);
    return () => window.clearTimeout(timer);
  }, [reportFlow?.filename, reportFlow?.screens.length, fitMap]);

  // 滚轮缩放（非 passive，才能阻止页面滚动）
  useEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.12 : -0.12;
      setMapZoom((value) => Math.min(2.4, Math.max(0.25, Number((value + delta).toFixed(3)))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [reportTab, reportFlow?.filename]);

  // 拖拽平移
  const startDrag = (event: React.MouseEvent) => {
    setMapDragging(true);
    dragOrigin.current = { x: event.clientX - mapOffset.x, y: event.clientY - mapOffset.y };
    const onMove = (moveEvent: MouseEvent) => {
      setMapOffset({
        x: moveEvent.clientX - dragOrigin.current.x,
        y: moveEvent.clientY - dragOrigin.current.y,
      });
    };
    const onUp = () => {
      setMapDragging(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // 全屏：使用浏览器原生 Fullscreen API
  const enterFullscreen = async () => {
    const el = fullscreenRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) await el.requestFullscreen();
      setIsFullscreen(true);
    } catch {
      setIsFullscreen(false);
    }
  };

  const exitFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      /* ignore */
    }
    setIsFullscreen(false);
  };

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  /**
   * 画面下方的业务动作说明。
   * 采用「到达语义」：画面 N 展示的是「把用户带到这个画面的那一步」，
   * 这样截图和文案永远指向同一件事（例如：敏宝知识大全的页面 + 「点击敏宝知识大全」）。
   */
  const captionFor = (screenIndex: number) => {
    const step = [...steps].reverse().find((item) => item.to === screenIndex && item.executed !== false);
    if (step) return step.title || step.description || '待整理业务说明';
    if (screenIndex === 0) return '测试起点';
    return '本次测试执行完毕';
  };

  const stepText = (step: ReportFlow['steps'][number]) =>
    [step.title, step.description].filter(Boolean).join(' · ') || '待整理业务说明';

  const handleDelete = async (id: string) => {
    await api.deleteReport(id);
    await onRefresh();
  };

  const triggerDownload = (id: string, format: 'html' | 'md' | 'json') => {
    window.open(`/api/reports/${encodeURIComponent(id)}/export?format=${format}`, '_blank');
  };

  return (
    <div className="space-y-4">
      {/* Compact Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200 no-print">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950">
            测试报告与导出中心
          </h1>
          <p className="text-xs text-zinc-500 mt-0.5">
            查看官方可视化截图回放、步骤耗时与日志，支持导出 HTML / Markdown / JSON 及打印 PDF。
          </p>
        </div>

        {active && (
          <div className="flex flex-wrap items-center gap-2">
            {active.midsceneReportUrl && (
              <a
                href={active.midsceneReportUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-zinc-950 text-white text-xs font-medium hover:bg-zinc-800"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                新窗口打开官方截图回放
              </a>
            )}
            <button
              onClick={() => triggerDownload(active.id, 'html')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium ${
                active.midsceneReportUrl
                  ? 'border border-zinc-300 bg-white text-zinc-800 hover:border-zinc-950'
                  : 'bg-zinc-950 text-white hover:bg-zinc-800'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              导出 HTML 报告
            </button>
            <button
              onClick={() => triggerDownload(active.id, 'md')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950"
            >
              <FileText className="w-3.5 h-3.5" />
              导出 Markdown（飞书友好）
            </button>
            <button
              onClick={() => triggerDownload(active.id, 'json')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              JSON
            </button>
            <button
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-zinc-300 bg-white text-xs font-medium text-zinc-800 hover:border-zinc-950"
            >
              <Printer className="w-3.5 h-3.5" />
              打印 / PDF
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left List (collapsible for consistent full-width report viewing) */}
        {!hideList && (
          <div className="lg:col-span-3 bg-white border border-zinc-200 rounded-lg p-4 space-y-3 no-print">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索套件名 / 设备 / 报告 ID..."
              className="w-full pl-8 pr-3 py-2 text-xs border border-zinc-300 rounded-md focus:outline-none focus:border-zinc-950"
            />
          </div>

          <div className="space-y-2 max-h-[620px] overflow-y-auto pr-1">
            {filtered.length === 0 ? (
              <div className="text-xs text-zinc-400 text-center py-8">无匹配报告</div>
            ) : (
              filtered.map((r) => {
                const isSelected = active?.id === r.id;
                return (
                  <div
                    key={r.id}
                    onClick={() => onSelectReport(r.id)}
                    className={`p-3 rounded-md border cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-zinc-950 bg-zinc-950 text-white'
                        : 'border-zinc-200 bg-white hover:border-zinc-400'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-semibold truncate">{r.suiteName}</div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDelete(r.id);
                        }}
                        className={`p-0.5 ${
                          isSelected ? 'text-zinc-400 hover:text-white' : 'text-zinc-400 hover:text-zinc-950'
                        }`}
                        title="删除报告"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    <div
                      className={`mt-1.5 flex items-center justify-between text-[10px] font-mono ${
                        isSelected ? 'text-zinc-300' : 'text-zinc-500'
                      }`}
                    >
                      <span>{r.status === 'passed' ? 'PASS' : r.status === 'partial' ? 'PART' : 'FAIL'} · {r.summary.passRate}%</span>
                      <span>{(r.durationMs / 1000).toFixed(1)}s</span>
                    </div>
                    <div
                      className={`mt-1 text-[10px] font-mono truncate ${
                        isSelected ? 'text-zinc-400' : 'text-zinc-400'
                      }`}
                    >
                      {new Date(r.startedAt).toLocaleString()} · {r.deviceSerial}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
        )}

        {/* Right Detail (fixed consistent viewport height & full-width toggle) */}
        <div className={`${hideList ? 'lg:col-span-12' : 'lg:col-span-9'} bg-white border border-zinc-200 rounded-lg p-6`}>
          {!active ? (
            <div className="text-xs text-zinc-400 text-center py-20">暂无可展示的报告</div>
          ) : (
            <div className="space-y-6">
              {/* Top Header */}
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-zinc-200">
                <div>
                  <div className="text-[11px] font-mono text-zinc-400">{active.id}</div>
                  <h2 className="text-xl font-semibold text-zinc-950 mt-0.5">{active.suiteName}</h2>
                  <div className="text-xs text-zinc-500 mt-1">
                    目标小程序：{active.miniAppName || '-'} · 设备：{active.deviceName} ({active.deviceSerial})
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setHideList((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-300 bg-white text-xs text-zinc-700 hover:border-zinc-950 no-print"
                    title="收起/展开左侧历史列表，固定大视野阅读报告"
                  >
                    {hideList ? <PanelLeftOpen className="w-3.5 h-3.5" /> : <PanelLeftClose className="w-3.5 h-3.5" />}
                    {hideList ? '展开列表' : '宽屏固定视图'}
                  </button>
                  <div className="inline-flex flex-wrap rounded-md border border-zinc-300 p-0.5 bg-zinc-50 no-print">
                    <button
                      onClick={() => setReportTab('flow')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                        reportTab === 'flow' ? 'bg-zinc-950 text-white' : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                    >
                      <GitBranch className="w-3.5 h-3.5" />
                      卡片 Flow
                    </button>
                    {active.midsceneReportUrl && (
                      <button
                        onClick={() => setReportTab('replay')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                          reportTab === 'replay' ? 'bg-zinc-950 text-white' : 'text-zinc-600 hover:text-zinc-950'
                        }`}
                      >
                        <Images className="w-3.5 h-3.5" />
                        官方回放
                      </button>
                    )}
                    <button
                      onClick={() => setReportTab('detail')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                        reportTab === 'detail' ? 'bg-zinc-950 text-white' : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                    >
                      <List className="w-3.5 h-3.5" />
                      结构化明细
                    </button>
                    <button
                      onClick={() => setReportTab('excel')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                        reportTab === 'excel' ? 'bg-zinc-950 text-white' : 'text-zinc-600 hover:text-zinc-950'
                      }`}
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      Excel
                    </button>
                  </div>
                  <span
                    className={`px-3 py-1.5 rounded text-xs font-mono font-semibold ${
                      active.status === 'passed'
                        ? 'bg-zinc-950 text-white'
                        : 'border-2 border-zinc-950 text-zinc-950'
                    }`}
                  >
                    {active.status === 'passed'
                      ? 'ALL PASSED'
                      : active.status === 'stopped'
                      ? 'STOPPED'
                      : 'FAILED'}
                  </span>
                </div>
              </div>

              {/* Embedded Official Midscene Visual Replay (with per-step screenshots & bounding boxes) */}
              {reportTab === 'replay' && active.midsceneReportUrl ? (
                <div className="space-y-3">
                  <div className="text-xs text-zinc-500 flex items-center justify-between">
                    <span>以下为官方 Midscene 完整可视化回放报告（包含每步手机截图、红框点击位置与 AI 推理链）</span>
                    <a
                      href={active.midsceneReportUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-zinc-950 underline font-medium"
                    >
                      全屏打开 →
                    </a>
                  </div>
                  <div className="border border-zinc-200 rounded-lg overflow-auto bg-white">
                    <iframe
                      src={active.midsceneReportUrl}
                      title="Midscene Visual Replay Report"
                      style={{ minWidth: '1040px', height: '80vh' }}
                      className="w-full border-0 block"
                    />
                  </div>
                </div>
              ) : reportTab === 'excel' ? (
                <div className="border border-dashed border-zinc-300 rounded-lg bg-zinc-50 px-6 py-14 text-center">
                  <FileSpreadsheet className="w-8 h-8 mx-auto text-zinc-400" />
                  <h3 className="mt-3 text-sm font-semibold text-zinc-900">Excel 报告</h3>
                  <p className="mt-1 text-xs text-zinc-500">
                    后续可将步骤、耗时、状态、设备和失败原因导出为 Excel。
                  </p>
                </div>
              ) : reportTab === 'flow' ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                      <div className="text-[10px] font-mono uppercase text-zinc-500">测试结果</div>
                      <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                        {active.status === 'passed' ? '通过' : active.status === 'partial' ? '部分通过' : active.status === 'stopped' ? '已终止' : '失败'}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                      <div className="text-[10px] font-mono uppercase text-zinc-500">实际画面</div>
                      <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                        {screens.length}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                      <div className="text-[10px] font-mono uppercase text-zinc-500">业务步骤</div>
                      <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                        {steps.length}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                      <div className="text-[10px] font-mono uppercase text-zinc-500">总耗时</div>
                      <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                        {(active.durationMs / 1000).toFixed(2)}s
                      </div>
                    </div>
                  </div>

                  {/* 报告级失败原因（业务步骤全部通过但断言未通过时也会显示） */}
                  {active.status !== 'passed' &&
                    (active.steps || []).filter((item) => item.status !== 'passed').length > 0 && (
                      <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3">
                        <div className="text-xs font-semibold text-red-800">测试未通过</div>
                        <div className="mt-1 space-y-1">
                          {(active.steps || [])
                            .filter((item) => item.status !== 'passed')
                            .map((item) => (
                              <div key={item.id} className="text-[11px] leading-relaxed text-red-700">
                                · {item.content}
                                {item.message ? ` — ${item.message}` : ''}
                              </div>
                            ))}
                        </div>
                      </div>
                    )}

                  {/* 真正的失败原因 —— 从上百行原始日志里提取出来的，
                      否则用户只看到「退出码 1，请查看日志」这种无用提示 */}
                  {active.errorSummary && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                        <span className="text-xs font-semibold text-red-900">
                          {active.errorSummary.title}
                        </span>
                        {active.errorSummary.at && (
                          <span className="text-[10px] font-mono text-red-400 ml-auto">
                            {active.errorSummary.at}
                          </span>
                        )}
                      </div>
                      <pre className="mt-2 text-[10px] font-mono text-red-800 whitespace-pre-wrap break-all bg-red-100/60 rounded p-2 leading-relaxed max-h-[180px] overflow-y-auto">
                        {active.errorSummary.message}
                      </pre>
                      {active.errorSummary.advice && (
                        <div className="mt-2 text-[11px] text-red-900 leading-relaxed flex gap-1.5">
                          <Lightbulb className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-500" />
                          <span>{active.errorSummary.advice}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 盲测三段式的阶段与计划 —— 让人知道「计划是什么、跑到哪、结果如何」 */}
                  {active.phases && active.phases.length > 0 && (
                    <div className="rounded-lg border border-zinc-200 overflow-hidden">
                      <div className="px-4 py-2 bg-zinc-50 border-b border-zinc-200 text-xs font-semibold text-zinc-900">
                        执行阶段
                      </div>
                      <div className="divide-y divide-zinc-100">
                        {active.phases.map((ph) => (
                          <div key={ph.key} className="px-4 py-2 flex items-center gap-2 text-[11px]">
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                ph.status === 'passed'
                                  ? 'bg-emerald-500'
                                  : ph.status === 'partial'
                                    ? 'bg-amber-400'
                                    : ph.status === 'failed'
                                      ? 'bg-red-500'
                                    : ph.status === 'running'
                                      ? 'bg-zinc-900'
                                      : 'bg-zinc-300'
                              }`}
                            />
                            <span
                              className={`font-medium shrink-0 ${
                                ph.status === 'failed' ? 'text-red-700' : 'text-zinc-800'
                              }`}
                            >
                              {ph.label}
                            </span>
                            {ph.detail && (
                              <span className="text-zinc-500 truncate min-w-0">{ph.detail}</span>
                            )}
                            <span className="ml-auto text-zinc-400 font-mono shrink-0">
                              {ph.elapsedMs ? `${(ph.elapsedMs / 1000).toFixed(1)}s` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 耗时分解 —— 「这次测试时间花在哪了」 */}
                  {reportFlow?.timingStats && reportFlow.timingStats.totalMs > 0 && (
                    (() => {
                      const ts = reportFlow.timingStats!;
                      return (
                    <div className="rounded-lg border border-zinc-200 overflow-hidden">
                      <div className="px-4 py-2 bg-zinc-50 border-b border-zinc-200 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                          <Clock className="w-3.5 h-3.5 text-zinc-500" />
                          耗时分解
                        </span>
                        <span className="text-[10px] font-mono text-zinc-500">
                          {ts.taskCount} 个动作 · {(ts.totalMs / 1000).toFixed(1)}s
                        </span>
                      </div>
                      <div className="p-4 space-y-3">
                        {/* 模型 vs 设备 */}
                        <div>
                          <div className="flex items-center justify-between text-[10px] font-mono text-zinc-500 mb-1">
                            <span>
                              模型调用 {ts.modelPct}%（{(ts.modelMs / 1000).toFixed(0)}s）
                            </span>
                            <span>
                              设备操作与等待 {100 - ts.modelPct}%（{(ts.deviceMs / 1000).toFixed(0)}s）
                            </span>
                          </div>
                          <div className="h-2 rounded-full overflow-hidden flex bg-zinc-100">
                            <div className="bg-zinc-900 h-full" style={{ width: `${ts.modelPct}%` }} />
                            <div
                              className="bg-amber-400 h-full flex-1"
                              style={{ width: `${100 - ts.modelPct}%` }}
                            />
                          </div>
                        </div>

                        {/* 按动作类型 */}
                        <div className="space-y-1">
                          {ts.byKind.map((k) => (
                            <div key={k.kind} className="flex items-center gap-2 text-[11px]">
                              <span className="w-14 shrink-0 font-mono text-zinc-600">{k.kind}</span>
                              <span className="text-zinc-400 font-mono shrink-0">×{k.count}</span>
                              <div className="flex-1 h-1.5 rounded-full bg-zinc-100 overflow-hidden min-w-0">
                                <div
                                  className="h-full bg-zinc-800"
                                  style={{
                                    width: `${Math.round((k.cost / ts.totalMs) * 100)}%`,
                                  }}
                                />
                              </div>
                              <span className="w-14 text-right font-mono text-zinc-700 shrink-0">
                                {(k.cost / 1000).toFixed(0)}s
                              </span>
                              <span className="w-14 text-right font-mono text-zinc-400 shrink-0">
                                模型 {(k.model / 1000).toFixed(0)}s
                              </span>
                            </div>
                          ))}
                        </div>

                        {/* 最慢的动作 */}
                        {ts.slowest.length > 0 && (
                          <div className="pt-2 border-t border-zinc-100">
                            <div className="text-[10px] font-mono uppercase text-zinc-400 mb-1">
                              最慢的动作
                            </div>
                            <div className="space-y-1">
                              {ts.slowest.map((s, i) => (
                                <div key={i} className="text-[11px] leading-relaxed">
                                  <span className="font-mono text-zinc-700">
                                    {(s.costMs / 1000).toFixed(1)}s
                                  </span>
                                  <span className="text-zinc-400 ml-1.5">
                                    {s.kind}
                                    {s.callAiMs > 0 && ` · 模型 ${(s.callAiMs / 1000).toFixed(1)}s`}
                                    {s.captureAfterCallingMs > 0 &&
                                      ` · 截图后处理 ${(s.captureAfterCallingMs / 1000).toFixed(1)}s`}
                                  </span>
                                  {s.error && (
                                    <div className="text-[10px] text-red-600 font-mono break-all mt-0.5">
                                      {s.error.slice(0, 120)}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                      );
                    })()
                  )}

                  {active.blindTest?.plannedSteps?.length ? (
                    <div className="rounded-lg border border-zinc-200 overflow-hidden">
                      <div className="px-4 py-2 bg-zinc-50 border-b border-zinc-200 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-zinc-900">测试计划</span>
                        <span className="text-[10px] font-mono text-zinc-500">
                          {active.blindTest.plannedSteps.length} 步 ·{' '}
                          {active.blindTest.planSource === 'reused' ? '复用已有计划' : '模型规划'}
                        </span>
                      </div>
                      <div className="divide-y divide-zinc-100">
                        {active.blindTest.plannedSteps.map((ps, i) => (
                          <div key={i} className="px-4 py-2">
                            <div className="text-[11px] font-medium text-zinc-900">
                              {i + 1}. {ps.title}
                            </div>
                            <div className="text-[10px] text-zinc-500 mt-0.5 leading-relaxed">
                              {ps.instruction}
                            </div>
                            {ps.checks && (
                              <div className="text-[10px] text-zinc-400 mt-0.5 leading-relaxed">
                                校验：{ps.checks}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/* 盲测三段式：探索发现 / 规划步骤 */}
                  {active.blindTest && (
                    <div className="space-y-4">
                      <div className="rounded-lg border border-zinc-200 bg-white p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                          <div>
                            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                              ① 探索发现
                            </h3>
                            <p className="mt-1 text-xs text-zinc-500">
                              盲测主题「{active.blindTest.theme}」（{active.blindTest.depthLabel}档）——
                              机器先摸了一遍底，这里是它看到的「里面有什么」。
                            </p>
                          </div>
                          {active.blindTest.explorationReportUrl && (
                            <a
                              href={active.blindTest.explorationReportUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-zinc-300 bg-white px-2.5 py-1 text-[11px] text-zinc-700 hover:border-zinc-950"
                            >
                              <ExternalLink className="h-3 w-3" />
                              探索阶段回放
                            </a>
                          )}
                        </div>
                        {active.blindTest.inventory.length ? (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {active.blindTest.inventory.map((item, index) => (
                              <div key={`${item.name}-${index}`} className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2">
                                <div className="text-xs font-semibold text-zinc-900">{item.name}</div>
                                {item.detail && <div className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">{item.detail}</div>}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="rounded-md border border-dashed border-zinc-300 px-3 py-4 text-center text-[11px] text-zinc-500">
                            本次未产出内容清单（探索阶段可能未完成）
                          </div>
                        )}
                      </div>

                      <div className="rounded-lg border border-zinc-200 bg-white p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                          <div>
                            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                              ② 规划步骤
                            </h3>
                            <p className="mt-1 text-xs text-zinc-500">
                              基于上面的内容清单自动规划，共 {active.blindTest.plannedSteps.length} 步。
                              {active.blindTest.planSource === 'fallback' && '（本次规划失败，已降级为直接使用探索动作）'}
                            </p>
                          </div>
                        </div>
                        {active.blindTest.plannedSteps.length ? (
                          <div className="overflow-hidden rounded-md border border-zinc-200">
                            <table className="w-full border-collapse text-left">
                              <thead>
                                <tr className="bg-zinc-50 text-[10px] font-mono uppercase text-zinc-500">
                                  <th className="border-b border-zinc-200 px-3 py-2">#</th>
                                  <th className="border-b border-zinc-200 px-3 py-2">测试目标</th>
                                  <th className="border-b border-zinc-200 px-3 py-2">执行动作</th>
                                  <th className="border-b border-zinc-200 px-3 py-2">验收点</th>
                                  <th className="border-b border-zinc-200 px-3 py-2">执行情况</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-zinc-100 text-xs">
                                {active.blindTest.plannedSteps.map((step, index) => (
                                  <tr key={`${step.title}-${index}`} className="align-top">
                                    <td className="px-3 py-2 font-mono text-zinc-400">{index + 1}</td>
                                    <td className="px-3 py-2 font-medium text-zinc-900">{step.title}</td>
                                    <td className="px-3 py-2 text-zinc-600">{step.instruction}</td>
                                    <td className="px-3 py-2 text-zinc-500">{step.checks || '-'}</td>
                                    <td className="px-3 py-2 text-[11px] text-zinc-500">
                                      {(() => {
                                        const related = steps.filter((s) => s.planIndex === index);
                                        if (!related.length) return '未执行';
                                        const failed = related.filter((s) => s.status === 'failed').length;
                                        return (
                                          <span className={failed ? 'text-red-600' : 'text-zinc-600'}>
                                            {related.length} 个动作{failed ? ` · ${failed} 处失败` : ''}
                                          </span>
                                        );
                                      })()}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <div className="rounded-md border border-dashed border-zinc-300 px-3 py-4 text-center text-[11px] text-zinc-500">
                            本次未生成独立计划
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">③ 执行结果</h3>
                        <span className="h-px flex-1 bg-zinc-200" />
                      </div>
                    </div>
                  )}

                  <div ref={fullscreenRef} className={isFullscreen ? 'fixed inset-0 z-50 bg-white p-4 flex flex-col gap-3 overflow-hidden' : ''}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">应用地图</h3>
                        <p className="mt-1 text-xs text-zinc-500">
                          每张卡片是一次真实手机画面，卡片下方是该画面上的业务动作；连线上的 Step NN 表示第几步业务动作。
                        </p>
                        {reportFlow?.modelUsage && Object.keys(reportFlow.modelUsage).length > 0 && (
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-zinc-500">
                            <span className="text-zinc-400">实际使用</span>
                            {Object.entries(reportFlow.modelUsage).map(([slot, models]) => (
                              <span key={slot}>
                                {slot === 'planning' ? '规划' : slot === 'insight' ? '视觉理解' : '执行'}：
                                {models.join(' / ')}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 no-print">
                        <div className="inline-flex items-center rounded border border-zinc-300 bg-white overflow-hidden">
                          <button onClick={() => setMapZoom((value) => Math.min(2.4, Number((value + 0.15).toFixed(2))))} className="px-2.5 py-1 text-xs text-zinc-700 hover:bg-zinc-50" title="放大">+</button>
                          <span className="px-1 text-[11px] font-mono text-zinc-500 border-x border-zinc-200">{Math.round(mapZoom * 100)}%</span>
                          <button onClick={() => setMapZoom((value) => Math.max(0.25, Number((value - 0.15).toFixed(2))))} className="px-2.5 py-1 text-xs text-zinc-700 hover:bg-zinc-50" title="缩小">−</button>
                        </div>
                        <button onClick={fitMap} className="rounded border border-zinc-300 bg-white px-2.5 py-1 text-[11px] text-zinc-700 hover:border-zinc-950">适配</button>
                        {isFullscreen ? (
                          <button onClick={exitFullscreen} className="inline-flex items-center gap-1 rounded border border-zinc-300 bg-white px-2.5 py-1 text-[11px] text-zinc-700 hover:border-zinc-950"><Minimize2 className="h-3.5 w-3.5" />退出全屏</button>
                        ) : (
                          <button onClick={enterFullscreen} className="inline-flex items-center gap-1 rounded border border-zinc-300 bg-white px-2.5 py-1 text-[11px] text-zinc-700 hover:border-zinc-950"><Maximize2 className="h-3.5 w-3.5" />全屏</button>
                        )}
                        <button
                          onClick={() => requestSemanticSummaries(reportFlow?.hasSemantics)}
                          disabled={semanticLoading}
                          className="inline-flex items-center gap-1 rounded bg-zinc-950 px-2.5 py-1 text-[11px] text-white hover:bg-zinc-800 disabled:opacity-60"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          {semanticLoading ? '整理中…' : reportFlow?.hasSemantics ? '重新整理业务动作' : '整理业务动作'}
                        </button>
                      </div>
                    </div>

                    {semanticError && (
                      <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{semanticError}</div>
                    )}

                    {flowLoading ? (
                      <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-5 py-12 text-center text-xs text-zinc-500">
                        正在读取 AI 实际执行过程...
                      </div>
                    ) : screens.length ? (
                      <div
                        ref={mapRef}
                        className={`relative overflow-hidden rounded-lg border border-zinc-200 bg-zinc-950 ${isFullscreen ? 'flex-1 min-h-0' : 'h-[660px]'} ${mapDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
                        onMouseDown={startDrag}
                      >
                        <div className="absolute inset-0 opacity-40" style={{ backgroundImage: 'radial-gradient(#71717a 1px, transparent 1px)', backgroundSize: '24px 24px' }} />
                        <div
                          className="absolute"
                          style={{
                            transform: `translate(${mapOffset.x}px, ${mapOffset.y}px) scale(${mapZoom})`,
                            transformOrigin: 'top left',
                            width: mapLayout.width,
                            height: mapLayout.height,
                          }}
                        >
                          <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
                            {steps.map((step) => {
                              const geometry = edgeGeometry(step.from, step.to);
                              if (!geometry || step.from === step.to) return null;
                              const label = `Step ${String(step.index + 1).padStart(2, '0')}`;
                              const midX = (geometry.x1 + geometry.x2) / 2;
                              const midY = (geometry.y1 + geometry.y2) / 2;
                              const stroke = step.status === 'failed' ? '#f87171' : '#a1a1aa';
                              return (
                                <g key={`edge-${step.index}`}>
                                  <line x1={geometry.x1} y1={geometry.y1} x2={geometry.x2} y2={geometry.y2} stroke={stroke} strokeWidth="2" markerEnd="url(#map-arrow)" />
                                  <rect x={midX - 28} y={midY - 10} width="56" height="20" rx="10" fill="#18181b" stroke={stroke} />
                                  <text x={midX} y={midY + 3.5} textAnchor="middle" fill="#fafafa" fontSize="9" fontWeight="600" fontFamily="ui-monospace, monospace">
                                    {label}
                                  </text>
                                </g>
                              );
                            })}
                            <defs>
                              <marker id="map-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                                <path d="M0,0 L0,6 L6,3 z" fill="#71717a" />
                              </marker>
                            </defs>
                          </svg>

                          {screens.map((screen, index) => {
                            const position = mapLayout.positions[index];
                            if (!position) return null;
                            const isSelected = index === selectedScreen;
                            return (
                              <button
                                key={`screen-${index}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setSelectedScreen(index);
                                }}
                                className={`absolute rounded-xl border bg-zinc-900 p-2 text-left shadow-2xl transition-shadow ${isSelected ? 'border-white ring-2 ring-zinc-400' : 'border-zinc-700 hover:border-zinc-400'}`}
                                style={{ left: position.x, top: position.y, width: MAP_CARD_W, height: MAP_CARD_H }}
                              >
                                <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-400">
                                  <span className="font-mono">画面 {index + 1}</span>
                                  {index === 0 && <span className="rounded bg-zinc-800 px-1 py-0.5 text-[9px] text-zinc-300">起点</span>}
                                </div>
                                <img src={screen.screenshot || ''} alt={`画面 ${index + 1}`} className="h-[232px] w-full rounded-lg bg-black object-contain" />
                                <div className="mt-1.5 line-clamp-2 min-h-[30px] text-[10px] font-medium leading-snug text-zinc-200">
                                  {captionFor(index)}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                        {!reportFlow?.hasSemantics && (
                          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-zinc-700 bg-zinc-900/90 px-3 py-1.5 text-[11px] text-zinc-300">
                            点击「整理业务动作」生成业务步骤说明
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-zinc-300 bg-zinc-50 px-5 py-12 text-center text-xs text-zinc-500">
                        当前报告没有可解析的实际执行画面，请查看「结构化明细」。
                      </div>
                    )}
                  </div>

                  {/* 业务步骤明细 */}
                  {steps.length > 0 && (
                    <div>
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">业务步骤</h3>
                        <span className="text-[11px] text-zinc-400">
                          共 {steps.length} 步 · 由 AI 真实执行轨迹拆分而来
                        </span>
                      </div>
                      <div className="overflow-hidden rounded-lg border border-zinc-200">
                        <table className="w-full border-collapse text-left">
                          <thead>
                            <tr className="bg-zinc-50 text-[10px] font-mono uppercase text-zinc-500">
                              <th className="border-b border-zinc-200 px-3 py-2.5">步骤</th>
                              {active.blindTest && (
                                <th className="border-b border-zinc-200 px-3 py-2.5">对应计划</th>
                              )}
                              <th className="border-b border-zinc-200 px-3 py-2.5">业务动作</th>
                              <th className="border-b border-zinc-200 px-3 py-2.5">画面</th>
                              <th className="border-b border-zinc-200 px-3 py-2.5">结果</th>
                              <th className="border-b border-zinc-200 px-3 py-2.5">耗时</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100 text-xs">
                            {steps.map((step) => (
                              <tr
                                key={step.index}
                                onClick={() => setSelectedScreen(step.from)}
                                className={`cursor-pointer align-top hover:bg-zinc-50 ${selectedScreen === step.from ? 'bg-zinc-50' : ''}`}
                              >
                                <td className="px-3 py-2.5 font-mono text-zinc-500">
                                  Step {String(step.index + 1).padStart(2, '0')}
                                </td>
                                <td className="px-3 py-2.5">
                                  <div className="font-medium text-zinc-900">{step.title || '待整理'}</div>
                                  {step.description && <div className="mt-0.5 text-[11px] text-zinc-500">{step.description}</div>}
                                </td>
                                <td className="px-3 py-2.5 font-mono text-zinc-500">
                                  {step.from === step.to ? '未跳转' : `画面 ${step.from + 1} → 画面 ${step.to + 1}`}
                                </td>
                                <td className="px-3 py-2.5">
                                  <span className={`inline-flex items-center gap-1 ${step.status === 'failed' ? 'text-red-600' : 'text-zinc-700'}`}>
                                    {step.status === 'failed' ? <XCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                                    {step.status === 'failed'
                                      ? '未执行'
                                      : step.businessResult || (step.loadingState === 'blank' ? '页面内容正常' : '正常')}
                                  </span>
                                  {step.loadingState === 'blank' && (
                                    <div className="mt-1 inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
                                      <AlertTriangle className="h-3 w-3" />
                                      打开时有空白/加载中画面
                                    </div>
                                  )}
                                  {typeof step.settleMs === 'number' && step.settleMs > SLOW_LOAD_MS && (
                                    <div className="mt-1 inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] text-red-700">
                                      <AlertTriangle className="h-3 w-3" />
                                      页面加载耗时 {(step.settleMs / 1000).toFixed(1)}s，超过 {SLOW_LOAD_MS / 1000}s
                                    </div>
                                  )}
                                </td>
                                <td className="px-3 py-2.5 font-mono text-zinc-500">
                                  {step.durationMs ? `${(step.durationMs / 1000).toFixed(1)}s` : '-'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* 选中画面详情 */}
                  {screens[selectedScreen] && (
                    <div className="grid grid-cols-1 gap-4 rounded-lg border border-zinc-200 bg-white p-4 md:grid-cols-[200px_1fr]">
                      <img
                        src={screens[selectedScreen].screenshot || ''}
                        alt={`画面 ${selectedScreen + 1}`}
                        className="h-72 w-full rounded-lg bg-zinc-100 object-contain"
                      />
                      <div>
                        <div className="flex items-center justify-between">
                          <h4 className="text-sm font-semibold text-zinc-950">画面 {selectedScreen + 1}</h4>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => setSelectedScreen((value) => Math.max(0, value - 1))}
                              disabled={selectedScreen === 0}
                              className="rounded border border-zinc-300 bg-white px-2 py-1 text-[11px] text-zinc-600 disabled:opacity-40"
                            >
                              上一个
                            </button>
                            <button
                              onClick={() => setSelectedScreen((value) => Math.min(screens.length - 1, value + 1))}
                              disabled={selectedScreen === screens.length - 1}
                              className="rounded border border-zinc-300 bg-white px-2 py-1 text-[11px] text-zinc-600 disabled:opacity-40"
                            >
                              下一个
                            </button>
                          </div>
                        </div>
                        <div className="mt-2 text-sm font-medium text-zinc-900">{captionFor(selectedScreen)}</div>
                        <div className="mt-3 space-y-2">
                          {steps
                            .filter((step) => step.from === selectedScreen || step.to === selectedScreen)
                            .map((step) => (
                              <div key={step.index} className="rounded-md border border-zinc-200 bg-zinc-50 p-3 text-xs">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-[10px] text-zinc-500">Step {String(step.index + 1).padStart(2, '0')}</span>
                                  <span className="font-semibold text-zinc-900">{step.title || '待整理'}</span>
                                  {step.status === 'failed' && <span className="text-red-600">未执行</span>}
                                  {step.loadingState === 'blank' && (
                                    <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
                                      <AlertTriangle className="h-3 w-3" />
                                      打开时有空白/加载中画面
                                    </span>
                                  )}
                                </div>
                                {step.description && <div className="mt-1 text-zinc-600">{step.description}</div>}
                                {step.errorMessage && <div className="mt-1 text-[11px] text-red-600">{step.errorMessage}</div>}
                                <div className="mt-2 font-mono text-[10px] text-zinc-400">
                                  {step.from === selectedScreen ? '从此画面出发' : '进入此画面'} ·{' '}
                                  {step.durationMs ? `${(step.durationMs / 1000).toFixed(2)}s` : '耗时未记录'}
                                </div>
                              </div>
                            ))}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                {/* 业务步骤明细：报告的主线，优先展示 */}
                {steps.length > 0 && (
                  <div>
                    <div className="mb-3">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">业务步骤明细</h3>
                      <p className="mt-1 text-xs text-zinc-500">
                        由 AI 真实执行轨迹拆分而来，与应用地图中的 Step NN 一一对应。
                      </p>
                    </div>
                    <div className="overflow-hidden rounded-lg border border-zinc-200">
                      <table className="w-full border-collapse text-left">
                        <thead>
                          <tr className="bg-zinc-50 text-[10px] font-mono uppercase text-zinc-500">
                            <th className="border-b border-zinc-200 px-3 py-2.5">步骤</th>
                            <th className="border-b border-zinc-200 px-3 py-2.5">业务动作</th>
                            <th className="border-b border-zinc-200 px-3 py-2.5">画面</th>
                            <th className="border-b border-zinc-200 px-3 py-2.5">结果</th>
                            <th className="border-b border-zinc-200 px-3 py-2.5">耗时</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-100 text-xs">
                          {steps.map((step) => (
                            <tr key={step.index} className="align-top">
                              <td className="px-3 py-2.5 font-mono text-zinc-500">
                                Step {String(step.index + 1).padStart(2, '0')}
                              </td>
                              {active.blindTest && (
                                <td className="px-3 py-2.5 text-[11px] text-zinc-500">
                                  {active.blindTest.plannedSteps[step.planIndex ?? 0]?.title
                                    ? `计划 ${(step.planIndex ?? 0) + 1} · ${active.blindTest.plannedSteps[step.planIndex ?? 0].title}`
                                    : '-'}
                                </td>
                              )}
                              <td className="px-3 py-2.5">
                                <div className="font-medium text-zinc-900">{step.title || '待整理'}</div>
                                {step.description && <div className="mt-0.5 text-[11px] text-zinc-500">{step.description}</div>}
                              </td>
                              <td className="px-3 py-2.5 font-mono text-zinc-500">
                                画面 {step.from + 1} → 画面 {step.to + 1}
                              </td>
                              <td className="px-3 py-2.5">
                                <span className={`inline-flex items-center gap-1 ${step.status === 'failed' ? 'text-red-600' : 'text-zinc-700'}`}>
                                  {step.status === 'failed' ? <XCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                                  {step.businessResult || (step.status === 'failed' ? '执行失败' : '正常')}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 font-mono text-zinc-500">
                                {step.durationMs ? `${(step.durationMs / 1000).toFixed(1)}s` : '-'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* 技术明细：次级信息，默认折叠 */}
                <details className="rounded-lg border border-zinc-200 bg-white" open={steps.length === 0}>
                  <summary className="cursor-pointer select-none px-4 py-3 text-xs font-medium text-zinc-700 hover:text-zinc-950">
                    技术明细 · 原始提示步骤 / 模型路由 / 运行日志
                  </summary>
                  <div className="space-y-5 border-t border-zinc-200 p-4">

              {/* Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                  <div className="text-[10px] font-mono uppercase text-zinc-500">提示步骤</div>
                  <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                    {active.summary.passed}/{active.summary.total}
                  </div>
                </div>
                <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                  <div className="text-[10px] font-mono uppercase text-zinc-500">通过率</div>
                  <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                    {active.summary.passRate}%
                  </div>
                </div>
                <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                  <div className="text-[10px] font-mono uppercase text-zinc-500">总耗时</div>
                  <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                    {(active.durationMs / 1000).toFixed(2)}s
                  </div>
                </div>
                <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                  <div className="text-[10px] font-mono uppercase text-zinc-500">估算 Token</div>
                  <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                    {active.summary.estimatedTokens.toLocaleString()}
                  </div>
                </div>
              </div>

              {/* Model Snapshot */}
              <div className="px-4 py-3 rounded-md bg-zinc-100 text-xs font-mono text-zinc-700 flex flex-wrap gap-x-6 gap-y-1">
                <span>PLANNING: {active.modelSnapshot?.planning}</span>
                <span>INSIGHT: {active.modelSnapshot?.insight}</span>
                <span>LOCATE: {active.modelSnapshot?.locate}</span>
                <span>CACHE: {active.modelSnapshot?.cacheEnabled ? 'ON' : 'OFF'}</span>
              </div>

              {/* Steps Table */}
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-3">
                  原始提示步骤
                </h3>
                <div className="border border-zinc-200 rounded-md overflow-hidden">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-zinc-50 border-b border-zinc-200 text-[10px] font-mono uppercase text-zinc-500">
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">类型 / 指令</th>
                        <th className="py-2.5 px-3">模型角色</th>
                        <th className="py-2.5 px-3">耗时 / Token</th>
                        <th className="py-2.5 px-3">状态</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 text-xs">
                      {active.steps.map((st) => (
                        <tr key={st.id} className="align-top">
                          <td className="py-3 px-3 font-mono text-zinc-400">{st.index}</td>
                          <td className="py-3 px-3">
                            <span className="inline-block font-mono text-[10px] px-1.5 py-0.5 rounded border border-zinc-200 bg-zinc-50 text-zinc-700 mr-1.5">
                              {st.type}
                            </span>
                            <span className="text-zinc-900">{st.content}</span>
                            {st.message && (
                              <div className="text-[11px] text-zinc-500 mt-1">{st.message}</div>
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono text-[11px] text-zinc-600 whitespace-nowrap">
                            <div>{st.roleUsed}</div>
                            <div className="text-zinc-400">{st.modelUsed}</div>
                          </td>
                          <td className="py-3 px-3 font-mono text-[11px] text-zinc-600 whitespace-nowrap">
                            <div>{(st.durationMs / 1000).toFixed(2)}s</div>
                            <div className="text-zinc-400">{st.tokens} tok</div>
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            {st.status === 'passed' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-mono font-medium text-zinc-950">
                                <CheckCircle2 className="w-3.5 h-3.5" /> PASS
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] font-mono font-medium text-zinc-700">
                                <XCircle className="w-3.5 h-3.5" /> FAIL
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Logs */}
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-2">
                  运行终端日志
                </h3>
                <pre className="bg-zinc-950 text-zinc-300 p-4 rounded-md text-[11px] font-mono overflow-x-auto max-h-60 leading-relaxed">
                  {(active.logs || []).join('\n')}
                </pre>
              </div>
                  </div>
                </details>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
