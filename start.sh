#!/usr/bin/env bash
# AutoQA Studio —— 沙箱内常驻服务启动 / 守护脚本
#
# 用法：
#   ./start.sh          # 前台运行守护循环（崩溃自动拉起），Ctrl+C 退出
#   ./start.sh --daemon  # 后台常驻（setsid 脱离会话）
#   ./start.sh --status   # 查看健康状态
#   ./start.sh --stop     # 停止服务
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-3080}"
LOG="${AUTOQA_LOG:-/tmp/autoqa-${PORT}.log}"
PIDFILE="/tmp/autoqa-${PORT}.supervisor.pid"

health() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT}/" 2>/dev/null)"
  if [ "$code" = "200" ]; then
    echo "健康检查通过: http://127.0.0.1:${PORT}/ -> HTTP ${code}"
    return 0
  fi
  echo "健康检查失败: http://127.0.0.1:${PORT}/ -> HTTP ${code:-连接失败}"
  return 1
}

free_port() {
  local pids
  pids="$(lsof -t -i:"${PORT}" 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    echo "停止占用 ${PORT} 端口的进程: ${pids}"
    # shellcheck disable=SC2086
    kill ${pids} 2>/dev/null
    sleep 2
    pids="$(lsof -t -i:"${PORT}" 2>/dev/null || true)"
    # shellcheck disable=SC2086
    [ -n "$pids" ] && kill -9 ${pids} 2>/dev/null
    sleep 1
  fi
}

run_supervisor() {
  cd "$ROOT" || exit 1
  while true; do
    echo "[supervisor] $(date -Is) 启动 node server/index.js (PORT=${PORT})" >>"$LOG"
    PORT="$PORT" node server/index.js >>"$LOG" 2>&1
    echo "[supervisor] $(date -Is) 进程退出 (code=$?)，3 秒后自动重启" >>"$LOG"
    sleep 3
  done
}

case "${1:-}" in
  --status)
    health
    echo "--- 进程 ---"
    ps -o pid,ppid,etime,cmd -p "$(lsof -t -i:"${PORT}" 2>/dev/null | head -1)" 2>/dev/null || echo "无监听进程"
    echo "--- 日志尾部 ---"
    tail -n 15 "$LOG" 2>/dev/null || echo "无日志"
    ;;
  --stop)
    if [ -f "$PIDFILE" ]; then
      kill "$(cat "$PIDFILE")" 2>/dev/null
      rm -f "$PIDFILE"
    fi
    free_port
    echo "已停止"
    ;;
  --daemon)
    free_port
    setsid nohup "$0" >/dev/null 2>&1 < /dev/null &
    sleep 4
    echo $! >"$PIDFILE"
    health
    ;;
  *)
    free_port
    echo $$ >"$PIDFILE"
    run_supervisor
    ;;
esac
