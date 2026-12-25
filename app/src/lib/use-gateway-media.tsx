import * as React from 'react'
import { FadeImage } from '@/components/ui/fade-image'
import { getGatewayTransport } from '@/shared/api/transport'

/**
 * Resolve a media path (e.g. `/gateway/file/<token>` or external URL) through GatewayTransport.
 * On loopback desktop returns the direct URL synchronously (zero flash / zero fetch overhead).
 * Under authenticated `deviceToken` or E2EE Relay resolves asynchronously to a cached `blob:` URL.
 */
export function useGatewayMediaUrl(rawUrl?: string | null): string | null {
  const value = String(rawUrl || '').trim()
  const transport = getGatewayTransport()
  const syncUrl = value ? transport.peekMediaUrl(value) : null
  const [resolved, setResolved] = React.useState<string | null>(syncUrl)

  React.useEffect(() => {
    if (!value) {
      setResolved(null)
      return
    }
    const immediate = transport.peekMediaUrl(value)
    if (immediate) {
      setResolved(immediate)
      return
    }
    let cancelled = false
    void transport.resolveMediaUrl(value).then((url) => {
      if (!cancelled) setResolved(url)
    })
    return () => {
      cancelled = true
    }
  }, [transport, value])

  return syncUrl ?? resolved
}

export function GatewayFadeImage({
  src,
  ...props
}: Omit<React.ComponentProps<typeof FadeImage>, 'src'> & { src?: string | null }) {
  const resolved = useGatewayMediaUrl(src)
  if (!resolved) return null
  return <FadeImage {...props} src={resolved} />
}

export function GatewayVideo({
  src,
  ...props
}: Omit<React.VideoHTMLAttributes<HTMLVideoElement>, 'src'> & { src?: string | null }) {
  const resolved = useGatewayMediaUrl(src)
  if (!resolved) return null
  return <video {...props} src={resolved} />
}
