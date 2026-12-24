import { createRoot } from 'react-dom/client'
import './fonts.ts'
import './styles/app.css'
import './styles/report.css'
import App from './App.tsx'
import ShareView from './ShareView.tsx'
import { unpack } from './lib/share.ts'

const root = createRoot(document.getElementById('root')!)
const shared = location.hash.startsWith('#r-') ? unpack(decodeURIComponent(location.hash.slice(3))) : null
if (shared) {
  document.documentElement.classList.add('is-share')
  document.getElementById('boot')?.remove()
  root.render(<ShareView data={shared} />)
} else {
  // 키오스크: 우클릭·핀치줌·끌어 새로고침 방지
  window.addEventListener('contextmenu', (e) => e.preventDefault())
  document.addEventListener('gesturestart', (e) => e.preventDefault())
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault() }, { passive: false })
  // 재질을 굽는 동안(1~2초) 안내가 먼저 그려지게 한 프레임 양보한다
  requestAnimationFrame(() => setTimeout(() => root.render(<App />), 0))
}
