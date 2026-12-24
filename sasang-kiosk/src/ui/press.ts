/**
 * 천천히 꾹 누르는 손을 위한 보조.
 * 터치가 0.5초쯤을 넘기면 브라우저는 '길게 누르기'로 보고 click을 보내지 않는다. 손을 뗀 자리가 누른 버튼 위이면 대신 눌러 준다.
 */
export function slowPress() {
  let held: { b: HTMLElement; x: number; y: number; t: number; id: number } | null = null, clicked = -1
  const on = (type: string, f: (e: PointerEvent) => void) => window.addEventListener(type, f as EventListener, true)
  on('pointerdown', (e) => {
    const b = e.pointerType === 'mouse' || !e.isPrimary ? null : (e.target as Element).closest?.<HTMLElement>('button:not(.pm), .modal.tap')
    held = b ? { b, x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId } : null
  })
  on('pointercancel', () => { held = null })
  on('click', () => { clicked = performance.now() })
  on('pointerup', (e) => {
    const h = held, now = performance.now()
    held = null
    if (!h || h.id !== e.pointerId || now - h.t < 400 || Math.hypot(e.clientX - h.x, e.clientY - h.y) > 40 || !h.b.contains(document.elementFromPoint(e.clientX, e.clientY))) return
    setTimeout(() => { if (clicked < now && h.b.isConnected && !h.b.matches(':disabled')) h.b.click() }, 60)
  })
}
