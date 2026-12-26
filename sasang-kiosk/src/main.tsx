import { createRoot } from 'react-dom/client'
import './fonts.ts'
import './styles/app.css'
import './styles/report.css'
import App from './App.tsx'
import ShareView, { ShareBroken } from './ShareView.tsx'
import { slowPress } from './ui/press.ts'
import { unpack } from './lib/share.ts'

const root = createRoot(document.getElementById('root')!)
const link = location.hash.startsWith('#r-'), shared = link ? unpack(location.hash.slice(3)) : null
if (link) {
  document.documentElement.classList.add('is-share')
  document.getElementById('boot')?.remove()
  // 같은 창에 새 주소를 붙여 넣으면 # 뒤만 바뀌어 저절로 새로 열리지 않는다
  window.addEventListener('hashchange', () => location.reload())
  root.render(shared ? <ShareView data={shared} /> : <ShareBroken />)
} else {
  slowPress()
  // 키오스크: 우클릭·핀치줌·끌어 새로고침 방지
  window.addEventListener('contextmenu', (e) => e.preventDefault())
  document.addEventListener('gesturestart', (e) => e.preventDefault())
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault() }, { passive: false })
  // 재질을 굽는 동안(1~2초) 안내가 먼저 그려지게 한 프레임 양보한다
  requestAnimationFrame(() => setTimeout(() => root.render(<App />), 0))
}
