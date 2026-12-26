import { useState } from 'react'

import { GlassButton } from '@/components/liquid-glass'
import { GlassInput } from '@/components/liquid-glass/glass-input'
import { setServer } from '@/core/actions'

import { Sheet } from './Sheet'

/**
 * 服务器地址。安卓壳里没有「同源」这回事：首次启动必须先填一次；设置里的「服务器」也用它。
 */
export function ServerSheet({
  open,
  onClose,
  dismissible = true,
}: {
  open: boolean
  onClose: () => void
  /** 首启引导时不可关闭：连上服务器之前别的页面都没有意义。 */
  dismissible?: boolean
}) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (busy) return
    setBusy(true)
    const ok = await setServer(value)
    setBusy(false)
    if (ok) {
      setValue('')
      onClose()
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      dismissible={dismissible}
      title="连接服务器"
      description="填你的 Tessara 服务器地址。要联机的两个人必须连同一个服务器。"
      footer={
        <div className="flex gap-2">
          {dismissible ? (
            <GlassButton size="lg" className="flex-1" onClick={onClose}>
              取消
            </GlassButton>
          ) : null}
          <GlassButton
            size="lg"
            material="tinted"
            className="flex-1 bg-[#5b6cff] text-white"
            onClick={() => void submit()}
            disabled={busy || !value.trim()}
          >
            {busy ? '正在连接…' : '连接'}
          </GlassButton>
        </div>
      }
    >
      <div className="flex flex-col gap-3 pb-2">
        <GlassInput
          size="lg"
          className="w-full"
          aria-label="服务器地址"
          placeholder="https://api.example.com"
          value={value}
          onValueChange={setValue}
          autoFocus
        />
        <p className="px-1 text-[11px] leading-relaxed text-[var(--text-faint)]">
          还没有服务器？在电脑上用 Docker 镜像跑一份（见部署文档），把它的地址填在这里。
        </p>
      </div>
    </Sheet>
  )
}
