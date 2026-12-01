function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function exportReportMarkdown(report) {
  const lines = [
    `# 小程序自动化测试报告：${report.suiteName}`,
    '',
    `- **报告编号**：\`${report.id}\``,
    `- **目标小程序**：${report.miniAppName || '-'}`,
    `- **执行设备**：${report.deviceName} (\`${report.deviceSerial}\`)`,
    `- **运行模式**：${report.executionMode === 'live' ? '真机实测' : '离线演示模式'}`,
    `- **最终结果**：**${report.status === 'passed' ? 'PASS 通过' : 'FAIL 失败'}**`,
    `- **通过率**：${report.summary.passed}/${report.summary.total} (${report.summary.passRate}%)`,
    `- **总耗时**：${(report.durationMs / 1000).toFixed(2)}s`,
    `- **估算 Token**：${report.summary.estimatedTokens.toLocaleString()}`,
    `- **模型路由**：Planning=\`${report.modelSnapshot?.planning || '-'}\` | Insight=\`${report.modelSnapshot?.insight || '-'}\` | Locate=\`${report.modelSnapshot?.locate || '-'}\``,
    `- **开始时间**：${report.startedAt}`,
    '',
    '## 执行步骤明细',
    '',
    '| # | 指令类型 | 执行内容 | 模型角色 | 耗时 | Token | 状态 | 说明 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const st of report.steps || []) {
    lines.push(
      `| ${st.index} | \`${st.type}\` | ${String(st.content).replace(/\|/g, '\\|')} | ${st.roleUsed} (\`${st.modelUsed}\`) | ${(st.durationMs / 1000).toFixed(2)}s | ${st.tokens || 0} | **${st.status === 'passed' ? 'PASS' : 'FAIL'}** | ${String(st.message || '').replace(/\|/g, '\\|')} |`
    );
  }

  lines.push('', '## 执行日志', '', '```text', ...(report.logs || []), '```', '');
  return lines.join('\n');
}

function exportReportHtml(report) {
  const rows = (report.steps || [])
    .map(
      (st) => `
      <tr>
        <td class="mono">${st.index}</td>
        <td><span class="tag">${escapeHtml(st.type)}</span></td>
        <td>${escapeHtml(st.content)}</td>
        <td class="mono">${escapeHtml(st.roleUsed)}<br/><span class="muted">${escapeHtml(st.modelUsed)}</span></td>
        <td class="mono">${(st.durationMs / 1000).toFixed(2)}s</td>
        <td class="mono">${st.tokens || 0}</td>
        <td><span class="badge ${st.status === 'passed' ? 'pass' : 'fail'}">${st.status === 'passed' ? 'PASS' : 'FAIL'}</span></td>
        <td class="muted">${escapeHtml(st.message || '')}</td>
      </tr>`
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>测试报告 - ${escapeHtml(report.suiteName)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; padding: 40px 24px; background: #fafafa; color: #18181b; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; line-height: 1.5; }
  .wrap { max-width: 1080px; margin: 0 auto; background: #ffffff; border: 1px solid #e4e4e7; border-radius: 10px; padding: 32px; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #e4e4e7; padding-bottom: 20px; margin-bottom: 24px; }
  h1 { margin: 0 0 6px; font-size: 22px; font-weight: 700; color: #09090b; }
  .sub { font-size: 13px; color: #71717a; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 28px; }
  .card { border: 1px solid #e4e4e7; border-radius: 8px; padding: 14px 16px; background: #fafafa; }
  .card-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #71717a; }
  .card-val { font-size: 22px; font-weight: 700; margin-top: 4px; color: #09090b; font-family: ui-monospace, monospace; }
  .meta { font-size: 12px; color: #52525b; background: #f4f4f5; padding: 12px 16px; border-radius: 6px; margin-bottom: 24px; font-family: ui-monospace, monospace; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 28px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #71717a; border-bottom: 1px solid #d4d4d8; padding: 10px 8px; }
  td { border-bottom: 1px solid #f4f4f5; padding: 12px 8px; vertical-align: top; }
  .mono { font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
  .muted { color: #71717a; font-size: 12px; }
  .tag { display: inline-block; padding: 2px 6px; border: 1px solid #d4d4d8; border-radius: 4px; font-family: ui-monospace, monospace; font-size: 11px; background: #fafafa; }
  .badge { display: inline-block; padding: 3px 8px; border-radius: 4px; font-size: 11px; font-weight: 700; font-family: ui-monospace, monospace; }
  .badge.pass { background: #18181b; color: #ffffff; }
  .badge.fail { background: #ffffff; color: #09090b; border: 1.5px solid #09090b; text-decoration: line-through; }
  pre { background: #09090b; color: #e4e4e7; padding: 16px; border-radius: 8px; font-size: 12px; overflow-x: auto; font-family: ui-monospace, Menlo, monospace; }
  @media print { body { background: #fff; padding: 0; } .wrap { border: none; padding: 0; } }
</style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <div>
        <h1>${escapeHtml(report.suiteName)}</h1>
        <div class="sub">目标小程序：${escapeHtml(report.miniAppName || '-')} · 报告 ID：${escapeHtml(report.id)}</div>
      </div>
      <span class="badge ${report.status === 'passed' ? 'pass' : 'fail'}" style="font-size:13px;padding:6px 12px;">
        ${report.status === 'passed' ? 'ALL PASSED' : 'FAILED'}
      </span>
    </div>
    <div class="grid">
      <div class="card"><div class="card-label">通过率</div><div class="card-val">${report.summary.passRate}%</div></div>
      <div class="card"><div class="card-label">步骤统计</div><div class="card-val">${report.summary.passed}/${report.summary.total}</div></div>
      <div class="card"><div class="card-label">总耗时</div><div class="card-val">${(report.durationMs / 1000).toFixed(2)}s</div></div>
      <div class="card"><div class="card-label">估算 Token</div><div class="card-val">${report.summary.estimatedTokens.toLocaleString()}</div></div>
    </div>
    <div class="meta">
      设备：${escapeHtml(report.deviceName)} (${escapeHtml(report.deviceSerial)}) | 模式：${report.executionMode === 'live' ? '真机实测' : '演示模式'}<br/>
      模型路由：PLANNING=${escapeHtml(report.modelSnapshot?.planning)} / INSIGHT=${escapeHtml(report.modelSnapshot?.insight)} / LOCATE=${escapeHtml(report.modelSnapshot?.locate)}
    </div>
    <table>
      <thead>
        <tr><th>#</th><th>类型</th><th>测试指令</th><th>模型角色</th><th>耗时</th><th>Token</th><th>状态</th><th>执行详情</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <h2 style="font-size:15px;margin:0 0 10px;">执行日志</h2>
    <pre>${escapeHtml((report.logs || []).join('\n'))}</pre>
  </div>
</body>
</html>`;
}

module.exports = { exportReportMarkdown, exportReportHtml };
