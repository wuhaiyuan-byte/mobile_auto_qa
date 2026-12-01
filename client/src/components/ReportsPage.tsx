import React, { useEffect, useState } from 'react';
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
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { api } from '../api';
import type { TestReport } from '../types';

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
  const [reportTab, setReportTab] = useState<'replay' | 'detail'>('replay');
  const [hideList, setHideList] = useState(false);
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

  const handleDelete = async (id: string) => {
    await api.deleteReport(id);
    await onRefresh();
  };

  const triggerDownload = (id: string, format: 'html' | 'md' | 'json') => {
    window.open(`/api/reports/${encodeURIComponent(id)}/export?format=${format}`, '_blank');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-zinc-200 no-print">
        <div>
          <div className="text-[11px] font-mono uppercase tracking-widest text-zinc-400">
            REPORTS // ARCHIVE & EXPORT
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-950 mt-1">
            测试报告与导出中心
          </h1>
          <p className="text-sm text-zinc-500 mt-1">
            查看每次小程序视觉回归测试的完整步骤明细、Token 成本与日志，支持导出 HTML / Markdown / JSON 及打印 PDF。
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
                      <span>{r.status === 'passed' ? 'PASS' : 'FAIL'} · {r.summary.passRate}%</span>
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
                  {active.midsceneReportUrl && (
                    <div className="inline-flex rounded-md border border-zinc-300 p-0.5 bg-zinc-50 no-print">
                      <button
                        onClick={() => setReportTab('replay')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                          reportTab === 'replay' ? 'bg-zinc-950 text-white' : 'text-zinc-600'
                        }`}
                      >
                        <Images className="w-3.5 h-3.5" />
                        官方截图回放
                      </button>
                      <button
                        onClick={() => setReportTab('detail')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium ${
                          reportTab === 'detail' ? 'bg-zinc-950 text-white' : 'text-zinc-600'
                        }`}
                      >
                        <List className="w-3.5 h-3.5" />
                        结构化明细
                      </button>
                    </div>
                  )}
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
              {active.midsceneReportUrl && reportTab === 'replay' ? (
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
              ) : (
                <>

              {/* Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                  <div className="text-[10px] font-mono uppercase text-zinc-500">通过率</div>
                  <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                    {active.summary.passRate}%
                  </div>
                </div>
                <div className="p-3.5 rounded-md border border-zinc-200 bg-zinc-50">
                  <div className="text-[10px] font-mono uppercase text-zinc-500">通过步骤</div>
                  <div className="text-xl font-mono font-semibold text-zinc-950 mt-1">
                    {active.summary.passed}/{active.summary.total}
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
                  执行步骤明细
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
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
