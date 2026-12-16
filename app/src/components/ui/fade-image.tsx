import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * Single-source image renderer with subtle blur-to-sharp reveal (blur(10px) -> 0, 380ms Apple ease-out).
 * Cached images (`complete && naturalWidth > 0`) appear sharp immediately with zero replay.
 */
export function FadeImage({
  className,
  onLoad,
  ...rest
}: React.ImgHTMLAttributes<HTMLImageElement>) {
  const [loaded, setLoaded] = React.useState(false)
  const [instant, setInstant] = React.useState(false)
  const imgRef = React.useRef<HTMLImageElement | null>(null)

  React.useLayoutEffect(() => {
    const el = imgRef.current
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true)
      setInstant(true)
    } else {
      setLoaded(false)
      setInstant(false)
    }
  }, [rest.src])

  return (
    <img
      {...rest}
      ref={imgRef}
      onLoad={(e) => {
        setLoaded(true)
        onLoad?.(e)
      }}
      className={cn(
        !loaded ? 'media-reveal-blur bg-[var(--bg-pill)]' : instant ? '' : 'media-reveal-sharp',
        className,
      )}
    />
  )
}
