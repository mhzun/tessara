import { useEffect, useState, type CSSProperties } from 'react'

import { refreshGlassSoon } from '@/app/glass'
import { backgroundKey } from '@/core/actions'
import { app } from '@/core/state'
import { blobGet } from '@/core/storage'
import { useStore } from '@/core/store'

/**
 * 玻璃要「有东西可折射」的颜色场。
 *
 * 引擎会画下控件背后的 DOM：背景色和径向渐变看得到，CSS 滤镜看不到。所以这里是柔和的渐变色块
 * （缓慢漂移，让清晰玻璃有运动可折射），而不是 `filter: blur()`。尺寸用 `vmax` 而不是 `vw`：
 * 手机竖握时颜色留在上下边缘，不会抹满整个高屏；平板上也不会变成四个巨大的圆盘。只用三块，
 * 第四块在导航栏后面看不见，还多一次重绘。
 *
 * 开了自定义背景时改用一张图：它同样会被画进快照，玻璃就能折射壁纸。
 */
export function Backdrop() {
  const enabled = useStore(app, (state) => state.prefs.backgroundImage)
  const dim = useStore(app, (state) => state.prefs.backgroundDim)
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    let objectUrl: string | null = null
    const release = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      objectUrl = null
    }

    const load = () => {
      void blobGet(backgroundKey).then((blob) => {
        release()
        objectUrl = blob ? URL.createObjectURL(blob) : null
        setUrl(objectUrl)
        refreshGlassSoon()
      })
    }

    if (enabled) load()
    else {
      release()
      setUrl(null)
    }

    window.addEventListener('tessara:background', load)
    return () => {
      window.removeEventListener('tessara:background', load)
      release()
    }
  }, [enabled])

  useEffect(() => {
    refreshGlassSoon()
  }, [dim])

  const showImage = enabled && url !== null

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 overflow-hidden"
      style={{ background: 'var(--aurora-base)', zIndex: 0 }}
    >
      {showImage ? (
        <>
          <img src={url} alt="" className="absolute inset-0 size-full object-cover" onError={() => setUrl(null)} />
          <div className="absolute inset-0" style={{ background: 'var(--aurora-base)', opacity: dim / 100 }} />
        </>
      ) : (
        <>
          <div
            className="aurora-blob"
            style={
              {
                width: '96vmax',
                height: '96vmax',
                left: '-34vmax',
                top: '-46vmax',
                background: 'radial-gradient(circle at 50% 50%, var(--aurora-1), transparent 64%)',
                '--dx': '6%',
                '--dy': '8%',
                '--dur': '52s',
              } as CSSProperties
            }
          />
          <div
            className="aurora-blob"
            style={
              {
                width: '76vmax',
                height: '76vmax',
                right: '-30vmax',
                top: '-18vmax',
                background: 'radial-gradient(circle at 50% 50%, var(--aurora-2), transparent 62%)',
                '--dx': '-7%',
                '--dy': '10%',
                '--dur': '44s',
                '--delay': '-8s',
              } as CSSProperties
            }
          />
          <div
            className="aurora-blob"
            style={
              {
                width: '88vmax',
                height: '88vmax',
                left: '-14vmax',
                bottom: '-54vmax',
                background: 'radial-gradient(circle at 50% 50%, var(--aurora-3), transparent 60%)',
                '--dx': '8%',
                '--dy': '-7%',
                '--dur': '58s',
                '--delay': '-18s',
              } as CSSProperties
            }
          />
        </>
      )}

      <div className="grid-veil absolute inset-0 opacity-60" />

      {/* 盖在整个颜色场上的一层薄雾。
          手机上没有宽面板给控件垫底，玻璃直接坐在极光上——亮场上清晰玻璃会发白，看起来像塑料
          按钮。压暗之后颜色留在边缘（玻璃还能折射的地方），控件读起来是深色玻璃，和桌面端一致。 */}
      <div
        className="absolute inset-0"
        style={{ background: 'color-mix(in srgb, var(--aurora-base) 46%, transparent)' }}
      />

      {/* 轻微暗角，让屏幕中部保持可读。 */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(110% 72% at 50% -6%, transparent 18%, color-mix(in srgb, var(--aurora-base) 88%, transparent) 96%)',
        }}
      />
    </div>
  )
}
