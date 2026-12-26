import { useEffect, useState, type CSSProperties } from 'react'

import { backgroundKey } from '@/core/actions'
import { app } from '@/core/state'
import { blobGet } from '@/core/storage'
import { useStore } from '@/core/store'
import { refreshGlassSoon } from './glass'

const BLOBS: { size: string; pos: CSSProperties; color: string; dx: string; dy: string; dur: string; delay?: string }[] = [
  { size: '64vw', pos: { left: '-16vw', top: '-26vw' }, color: 'var(--aurora-1)', dx: '7%', dy: '9%', dur: '46s' },
  { size: '50vw', pos: { right: '-10vw', top: '-10vw' }, color: 'var(--aurora-2)', dx: '-8%', dy: '12%', dur: '38s', delay: '-6s' },
  { size: '46vw', pos: { left: '14vw', bottom: '-24vw' }, color: 'var(--aurora-3)', dx: '10%', dy: '-8%', dur: '52s', delay: '-14s' },
  { size: '38vw', pos: { right: '2vw', bottom: '-16vw' }, color: 'var(--aurora-4)', dx: '-6%', dy: '-10%', dur: '44s', delay: '-20s' },
]

/**
 * 玻璃要「有东西可折射」的颜色场。
 *
 * 引擎会画下控件背后的 DOM：背景色和径向渐变看得到，CSS 滤镜看不到。所以这里是柔和的渐变色块
 * （缓慢漂移，让清晰玻璃有运动可折射），而不是 `filter: blur()`。
 * 换了自定义背景时改用固定定位的 `<img>`：它同样会被画进快照，玻璃就能折射壁纸。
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
    <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden" style={{ background: 'var(--aurora-base)', zIndex: 0 }}>
      {showImage ? (
        <>
          <img src={url} alt="" className="absolute inset-0 size-full object-cover" onError={() => setUrl(null)} />
          <div className="absolute inset-0" style={{ background: 'var(--aurora-base)', opacity: dim / 100 }} />
        </>
      ) : (
        BLOBS.map((blob, index) => (
          <div
            key={index}
            className="aurora-blob"
            style={
              {
                width: blob.size,
                height: blob.size,
                ...blob.pos,
                background: `radial-gradient(circle at 50% 50%, ${blob.color}, transparent 64%)`,
                '--dx': blob.dx,
                '--dy': blob.dy,
                '--dur': blob.dur,
                '--delay': blob.delay ?? '0s',
              } as CSSProperties
            }
          />
        ))
      )}

      <div className="grid-veil absolute inset-0 opacity-70" />

      {/* 轻微暗角，让屏幕中部保持可读。 */}
      <div
        className="absolute inset-0"
        style={{
          background: 'radial-gradient(130% 95% at 50% -25%, transparent 30%, color-mix(in srgb, var(--aurora-base) 82%, transparent) 100%)',
        }}
      />
    </div>
  )
}
