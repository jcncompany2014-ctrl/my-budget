#!/usr/bin/env node
// 키오스크에 그대로 옮길 폴더를 만든다: npm run pack → release/mukgwang (압축해서 옮기면 된다)
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const here = fileURLToPath(new URL('.', import.meta.url)), dist = join(here, '../dist'), out = join(here, '../release/mukgwang')
if (!existsSync(join(dist, 'index.html'))) { console.error('먼저 npm run build 를 실행하세요.'); process.exit(1) }
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true })
cpSync(dist, join(out, 'app'), { recursive: true })
for (const f of ['serve.mjs', 'start.sh', 'stop.sh', 'start.bat', 'start.ps1', 'stop.bat', 'autostart.ps1', 'autostart-on.bat', 'autostart-off.bat', 'mukgwang.service']) cpSync(join(here, f), join(out, f))
// 메모장에서도 한글과 줄바꿈이 바로 보이게
writeFileSync(join(out, 'README.txt'), '\ufeff' + readFileSync(join(here, 'README.txt'), 'utf8').replace(/\r?\n/g, '\r\n'))
console.log(out)
