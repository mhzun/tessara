/**
 * 玻璃引擎只在宿主移动、尺寸变化或有人把页面标记为「过期」时才重拍背后的画面。
 * 页面内容整体换掉而玻璃宿主位置不变（切页、Tab 切换、背景更换）时，引擎会继续用旧画面，
 * 所以这里主动通知它：让每个宿主重新量尺寸，并让「包含宿主的盒子」滚一下，把页面标记为过期。
 */
export function refreshGlassLayout(): void {
  if (typeof document === 'undefined') return
  for (const host of document.querySelectorAll('[data-glass-host]')) {
    host.dispatchEvent(new Event('glass-measure'))
  }
  document.body.dispatchEvent(new Event('scroll'))
}

/** 连续两帧各通知一次，覆盖动画结束与布局稳定两个时刻。 */
export function refreshGlassSoon(): void {
  refreshGlassLayout()
  requestAnimationFrame(() => requestAnimationFrame(refreshGlassLayout))
}
