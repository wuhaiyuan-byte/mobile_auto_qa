#!/usr/bin/env bash
# AutoQA Studio —— 沙箱内常驻服务启动 / 守护脚本
#
# 用法：
#   ./start.sh            # 前台运行守护循环（崩溃自动拉起），Ctrl+C 退出
#   ./start.sh --daemon   # 后台常驻（setsid 脱离会话，进程组独立）
#   ./start.sh --status   # 健康检查 + 进程 + 日志尾部
#   ./start.sh --stop     # 停止（连同守护进程与子进程一起结束）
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

# 结束整个进程组（守护进程 + 它的 node 子进程）
kill_group() {
  local pid="$1"
  [ -z "$pid" ] && return
  kill -TERM -- "-${pid}" 2>/dev/null || kill -TERM "${pid}" 2>/dev/null || true
  sleep 1
  kill -KILL -- "-${pid}" 2>/dev/null || true
}

# 停掉所有本项目的 node 服务进程（不只监听端口的那个）。
# 注意：起服务失败时进程会因 EADDRINUSE 残留，必须一起清掉，否则会越积越多。
# 用 ps + comm 精确匹配 node 进程，避免 pgrep -f 误伤「命令行里恰好含同样字符串」的 shell。
service_pids() {
  ps -eo pid=,comm=,args= 2>/dev/null | awk '$2 == "node" && $0 ~ /server\/index\.js/ { print $1 }'
}

free_port() {
  local pids
  pids="$(service_pids)"
  if [ -n "$pids" ]; then
    echo "停止残留服务进程: $(echo "$pids" | tr '\n' ' ')"
    # shellcheck disable=SC2086
    kill -TERM ${pids} 2>/dev/null
    sleep 1
    pids="$(service_pids)"
    # shellcheck disable=SC2086
    [ -n "$pids" ] && kill -KILL ${pids} 2>/dev/null
    sleep 1
  fi
}

stop_all() {
  if [ -f "$PIDFILE" ]; then
    local sup
    sup="$(cat "$PIDFILE" 2>/dev/null)"
    if [ -n "$sup" ]; then
      kill_group "$sup"
      echo "已停止守护进程: ${sup}"
    fi
    rm -f "$PIDFILE"
  fi
  free_port
  echo "已停止"
}

run_supervisor() {
  cd "$ROOT" || exit 1
  echo $$ > "$PIDFILE"
  trap 'echo "[supervisor] 收到退出信号，停止子进程"; kill -TERM "${CHILD:-0}" 2>/dev/null; rm -f "$PIDFILE"; exit 0' TERM INT
  while true; do
    echo "[supervisor] $(date -Is) 启动 node server/index.js (PORT=${PORT})" >>"$LOG"
    PORT="$PORT" node server/index.js >>"$LOG" 2>&1 &
    CHILD=$!
    wait "$CHILD"
    local code=$?
    echo "[supervisor] $(date -Is) 子进程退出 (code=$code)，3 秒后自动重启" >>"$LOG"
    sleep 3
  done
}

case "${1:-}" in
  --status)
    health
    echo "--- 进程 ---"
    ps -eo pid,ppid,etime,cmd | grep "[n]ode server/index.js" || echo "无监听进程"
    echo "--- 日志尾部 ---"
    tail -n 15 "$LOG" 2>/dev/null || echo "无日志"
    ;;
  --stop)
    stop_all
    ;;
  --daemon)
    # 先彻底停掉旧实例（含守护进程），再拉起新的，避免两套守护互相抢端口
    stop_all >/dev/null 2>&1
    setsid nohup "$0" --supervise >/dev/null 2>&1 < /dev/null &
    sleep 1
    # 守护进程自己写入 pidfile，这里补记一次，方便 --stop 使用
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ -f "$PIDFILE" ] && break
      sleep 0.5
    done
    sleep 3
    health
    ;;
  --supervise)
    run_supervisor
    ;;
  *)
    stop_all >/dev/null 2>&1
    run_supervisor
    ;;
esac
