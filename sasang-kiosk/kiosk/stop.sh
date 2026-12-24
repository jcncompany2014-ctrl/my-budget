#!/usr/bin/env bash
# 실행 중인 묵광 키오스크를 멈춘다
STATE="${XDG_RUNTIME_DIR:-/tmp}/mukgwang-${PORT:-4173}"
[ -f "$STATE/pid" ] || { echo "실행 중이 아닙니다."; exit 0; }
P="$(cat "$STATE/pid")"
case "$(ps -o args= -p "$P" 2>/dev/null)" in *start.sh*) touch "$STATE/stop"; kill -TERM "$P" 2>/dev/null; echo "멈췄습니다.";; *) rm -rf "$STATE"; echo "실행 중이 아닙니다.";; esac
