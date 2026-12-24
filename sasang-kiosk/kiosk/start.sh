#!/usr/bin/env bash
# 묵광 키오스크 실행(Linux). 브라우저가 닫히면 다시 연다. 멈출 때: kiosk/stop.sh 또는 Ctrl+C
set -u
cd "$(dirname "$0")"
PORT="${PORT:-4173}"
STATE="${XDG_RUNTIME_DIR:-/tmp}/mukgwang-$PORT"
# 운영자 설정이 담기는 브라우저 프로필은 멈춰도 남긴다
PROFILE="${XDG_DATA_HOME:-$HOME/.local/share}/mukgwang/profile"
# 두 번 켜지 않는다(자동 실행과 손으로 켜기가 겹칠 때)
if command -v flock >/dev/null; then exec 9>"$STATE.lock"; flock -n 9 || { echo "이미 실행 중입니다. 멈추려면 ./stop.sh"; exit 0; }; fi
# 지난번에 비정상으로 끝나 남은 서버와 브라우저를 정리한다(이 키오스크가 연 것만)
if [ -f "$STATE/server" ]; then OLD="$(cat "$STATE/server")"; case "$(ps -o args= -p "$OLD" 2>/dev/null)" in *serve.mjs*"$PORT"*|*python3*"$PORT"*) kill "$OLD" 2>/dev/null; sleep 0.5;; esac; fi
if curl -fs -m 3 -o /dev/null "http://127.0.0.1:$PORT/"; then echo "포트 $PORT 을(를) 다른 프로그램이 쓰고 있습니다. PORT=4180 ./start.sh 처럼 바꿔 보세요."; exit 1; fi
mkdir -p "$STATE"; rm -f "$STATE/stop"; echo $$ > "$STATE/pid"
ROOT=""; for d in app ../dist; do [ -f "$d/index.html" ] && ROOT="$d" && break; done
[ -z "$ROOT" ] && { echo "앱 폴더가 없습니다. 먼저 npm run build 를 실행하세요."; exit 1; }
BROWSER="${BROWSER_BIN:-}"
if [ -z "$BROWSER" ]; then for b in google-chrome-stable google-chrome chromium chromium-browser microsoft-edge; do command -v "$b" >/dev/null && BROWSER="$b" && break; done; fi
[ -z "$BROWSER" ] && { echo "Chrome 또는 Chromium을 찾지 못했습니다. BROWSER_BIN 으로 경로를 알려 주세요."; exit 1; }
# snap으로 깔린 Chromium은 숨김 폴더에 쓰지 못한다
case "$BROWSER" in *chromium*) [ -x /snap/bin/chromium ] && PROFILE="$HOME/snap/chromium/common/mukgwang";; esac
mkdir -p "$PROFILE"
pkill -f -- "--user-data-dir=$PROFILE " 2>/dev/null && sleep 1

serve() {
if command -v node >/dev/null; then node serve.mjs "$PORT" "$ROOT" 9>&- & else
  python3 - "$PORT" "$ROOT" 9>&- <<'P' &
import http.server, sys
H = http.server.SimpleHTTPRequestHandler
H.extensions_map.update({'.wasm': 'application/wasm', '.js': 'text/javascript', '.webp': 'image/webp', '.woff2': 'font/woff2'})
http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), lambda *a: H(*a, directory=sys.argv[2])).serve_forever()
P
fi
  SERVER=$!; echo $SERVER > "$STATE/server"
}
serve; CHILD=""
N=""
trap 'kill $SERVER ${CHILD:+$CHILD} ${N:+$N} 2>/dev/null; rm -rf "$STATE"' EXIT
trap 'exit 0' INT TERM
for _ in $(seq 40); do curl -fs -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.25; done
kill -0 $SERVER 2>/dev/null || { echo "서버를 열지 못했습니다(포트 $PORT)."; exit 1; }
# 화면 꺼짐 방지(X11일 때)
command -v xset >/dev/null && [ -n "${DISPLAY:-}" ] && xset s off -dpms s noblank 2>/dev/null

NAP=3
while [ ! -f "$STATE/stop" ]; do
  T0=$SECONDS
  "$BROWSER" --kiosk --user-data-dir="$PROFILE" --no-first-run --no-default-browser-check --noerrdialogs --disable-session-crashed-bubble --hide-crash-restore-bubble \
    --use-fake-ui-for-media-stream --autoplay-policy=no-user-gesture-required --disable-pinch --overscroll-history-navigation=0 --disable-background-networking --disable-component-update --disable-sync \
    --disable-features=Translate --password-store=basic --ignore-gpu-blocklist ${EXTRA_FLAGS:-} "http://localhost:$PORT/${QUERY:-}" 9>&- &
  CHILD=$!
  # 브라우저를 지켜보며, 서버가 죽었으면 되살린다
  while kill -0 $CHILD 2>/dev/null; do kill -0 $SERVER 2>/dev/null || serve; sleep 5 9>&- & N=$!; wait -n $CHILD $N 2>/dev/null || wait $N; kill $N 2>/dev/null; done
  CHILD=""
  # 열리자마자 닫히기를 되풀이하면 점점 천천히 연다
  if [ $((SECONDS - T0)) -lt 10 ]; then NAP=$((NAP * 2 > 60 ? 60 : NAP * 2)); else NAP=3; fi
  [ -f "$STATE/stop" ] || { echo "브라우저가 닫혀 ${NAP}초 뒤 다시 엽니다."; sleep "$NAP" 9>&- & N=$!; wait $N; }
done
