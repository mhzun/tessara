import { Cancel01Icon, Maximize01Icon, MinusIcon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'

import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass'

import { desktop } from '@/desktop/bridge'
import { app } from '@/core/state'
import { useStore } from '@/core/store'

/** 桌面壳的窗口按钮（无边框窗口自己画标题栏）。浏览器里不渲染。 */
export function WindowControls() {
  const available = useStore(app, (state) => state.desktop.available)
  const tray = useStore(app, (state) => state.prefs.tray)
  if (!available) return null

  return (
    <GlassButtonGroup aria-label="窗口控制" size="md" className="ml-1">
      <GlassButtonGroupItem
        aria-label={tray ? '最小化到托盘' : '最小化'}
        onClick={() => void (tray ? desktop.hideToTray() : desktop.minimize())}
      >
        <HugeiconsIcon icon={MinusIcon} />
      </GlassButtonGroupItem>
      <GlassButtonGroupItem aria-label="最大化或还原" onClick={() => void desktop.toggleMaximize()}>
        <HugeiconsIcon icon={Maximize01Icon} />
      </GlassButtonGroupItem>
      <GlassButtonGroupItem aria-label={tray ? '关闭并隐藏到托盘' : '关闭'} onClick={() => void desktop.close()}>
        <HugeiconsIcon icon={Cancel01Icon} />
      </GlassButtonGroupItem>
    </GlassButtonGroup>
  )
}
