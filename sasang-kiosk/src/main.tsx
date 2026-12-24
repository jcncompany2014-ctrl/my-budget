import { createRoot } from 'react-dom/client'
import '@fontsource/noto-serif-kr/200.css'
import '@fontsource/noto-serif-kr/400.css'
import '@fontsource/noto-serif-kr/900.css'
import '@fontsource/hahmlet/300.css'
import '@fontsource/hahmlet/500.css'
import '@fontsource/cormorant-garamond/400-italic.css'
import '@fontsource/ibm-plex-mono/300.css'
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css'
import './styles/app.css'
import './styles/report.css'
import App from './App.tsx'
import ShareView from './ShareView.tsx'
import { unpack } from './lib/share.ts'

const root = createRoot(document.getElementById('root')!)
const shared = location.hash.startsWith('#r-') ? unpack(decodeURIComponent(location.hash.slice(3))) : null
if (shared) {
  document.documentElement.classList.add('is-share')
  root.render(<ShareView data={shared} />)
} else {
  // 키오스크: 우클릭·핀치줌·끌어 새로고침 방지
  window.addEventListener('contextmenu', (e) => e.preventDefault())
  document.addEventListener('gesturestart', (e) => e.preventDefault())
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault() }, { passive: false })
  root.render(<App />)
}
