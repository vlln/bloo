import * as React from 'react'
import jsQR from 'jsqr'
import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/sheet'
import { extractPairTokenFromInput } from '@/lib/gateway'
import { setupLocale, setupMessages } from './setup-text'

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>
}

type BarcodeDetectorCtor = new (opts: { formats: string[] }) => BarcodeDetectorLike

interface QrScannerModalProps {
  onDetected: (value: string) => void
  onClose: () => void
}

export function QrScannerModal({ onDetected, onClose }: QrScannerModalProps) {
  const t = setupMessages[setupLocale()]
  const videoRef = React.useRef<HTMLVideoElement | null>(null)
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const albumInputRef = React.useRef<HTMLInputElement | null>(null)
  const detectedRef = React.useRef(false)
  const onDetectedRef = React.useRef(onDetected)
  onDetectedRef.current = onDetected
  const [errorText, setErrorText] = React.useState<string | null>(null)
  const [albumError, setAlbumError] = React.useState<string | null>(null)
  const [starting, setStarting] = React.useState(true)

  const isAcceptablePayload = React.useCallback((raw: string): boolean => {
    const clean = raw.trim()
    if (!clean) return false
    if (extractPairTokenFromInput(clean)) return true
    if (/[#?&]pair=/.test(clean)) return true
    const compact = clean.toUpperCase().replace(/[^A-Z0-9]/g, '')
    return /^[2-9A-HJ-NP-Z]{8}$/.test(compact)
  }, [])

  const handleAlbumFile = React.useCallback(async (file: File | undefined) => {
    if (!file) return
    setAlbumError(null)
    try {
      const bitmap = await createImageBitmap(file)
      const canvas = canvasRef.current ?? document.createElement('canvas')
      const maxDim = 1280
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height, 1))
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('no canvas context')
      ctx.drawImage(bitmap, 0, 0, w, h)
      bitmap.close?.()
      const img = ctx.getImageData(0, 0, w, h)
      const res = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' })
      if (res?.data && isAcceptablePayload(res.data)) {
        detectedRef.current = true
        onDetectedRef.current(res.data.trim())
        return
      }
      setAlbumError(t.scanImageNotFound)
    } catch {
      setAlbumError(t.scanImageNotFound)
    }
  }, [isAcceptablePayload, t.scanImageNotFound])

  React.useEffect(() => {
    let cancelled = false
    let stream: MediaStream | null = null
    let timer: number | null = null

    const stopAll = () => {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
      if (stream) {
        for (const track of stream.getTracks()) track.stop()
        stream = null
      }
    }

    const handleCandidate = (raw: string) => {
      if (detectedRef.current || cancelled) return
      if (!isAcceptablePayload(raw)) return
      detectedRef.current = true
      stopAll()
      onDetectedRef.current(raw.trim())
    }

    const start = async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setStarting(false)
        setErrorText(t.scanUnavailable)
        return
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        })
        if (cancelled) {
          stopAll()
          return
        }
        const video = videoRef.current
        if (!video) {
          stopAll()
          return
        }
        video.srcObject = stream
        await video.play()
        setStarting(false)

        const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
        let detector: BarcodeDetectorLike | null = null
        if (typeof Detector === 'function') {
          try {
            detector = new Detector({ formats: ['qr_code'] })
          } catch {
            detector = null
          }
        }

        let scanning = false
        timer = window.setInterval(() => {
          if (cancelled || detectedRef.current || scanning) return
          const el = videoRef.current
          if (!el || el.readyState < 2 || el.videoWidth === 0 || el.videoHeight === 0) return
          scanning = true

          const scanFallback = () => {
            const canvas = canvasRef.current
            if (!canvas) return
            const targetW = Math.min(640, el.videoWidth)
            const targetH = Math.round((el.videoHeight / el.videoWidth) * targetW)
            if (canvas.width !== targetW) canvas.width = targetW
            if (canvas.height !== targetH) canvas.height = targetH
            const ctx = canvas.getContext('2d', { willReadFrequently: true })
            if (!ctx) return
            ctx.drawImage(el, 0, 0, targetW, targetH)
            const img = ctx.getImageData(0, 0, targetW, targetH)
            const res = jsQR(img.data, targetW, targetH, { inversionAttempts: 'dontInvert' })
            if (res?.data) handleCandidate(res.data)
          }

          if (detector) {
            void detector.detect(el)
              .then((codes) => {
                const hit = codes.find((c) => typeof c.rawValue === 'string' && c.rawValue.trim())
                if (hit?.rawValue) handleCandidate(hit.rawValue)
                else scanFallback()
              })
              .catch(() => {
                detector = null
                scanFallback()
              })
              .finally(() => {
                scanning = false
              })
          } else {
            try {
              scanFallback()
            } finally {
              scanning = false
            }
          }
        }, 200)
      } catch (err) {
        if (cancelled) return
        setStarting(false)
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name || '') : ''
        setErrorText(name === 'NotAllowedError' || name === 'PermissionDeniedError' ? t.scanDenied : t.scanUnavailable)
      }
    }

    void start()

    return () => {
      cancelled = true
      stopAll()
    }
  }, [isAcceptablePayload, t.scanDenied, t.scanUnavailable])

  return (
    <Sheet
      title={t.scanTitle}
      subtitle={t.scanHint}
      size="sm"
      onClose={onClose}
      footer={
        <div className="flex items-center justify-between gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => albumInputRef.current?.click()}>
            {t.scanFromAlbum}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {t.scanCancel}
          </Button>
        </div>
      }
    >
      <div className="p-4 flex flex-col items-center gap-3">
        {errorText ? (
          <div className="w-full rounded-[12px] bg-[var(--status-danger-soft)] px-4 py-6 text-center space-y-3">
            <div className="text-[13px] text-[var(--status-danger)]">{errorText}</div>
            <Button type="button" size="sm" variant="secondary" onClick={() => albumInputRef.current?.click()}>
              {t.scanFromAlbum}
            </Button>
          </div>
        ) : (
          <div className="relative w-full aspect-square max-w-[320px] overflow-hidden rounded-[14px] bg-black/90 border border-[var(--border-hairline)]">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
            <div className="pointer-events-none absolute inset-10 rounded-[12px] border-2 border-white/75 shadow-[0_0_0_9999px_rgba(0,0,0,0.32)]" />
            {starting && (
              <div className="absolute inset-0 flex items-center justify-center text-[12px] text-white/80">
                {t.scanOpening}
              </div>
            )}
          </div>
        )}
        {albumError && (
          <div className="w-full rounded-[10px] bg-[var(--status-danger-soft)] px-3 py-2 text-center text-[12px] text-[var(--status-danger)]">
            {albumError}
          </div>
        )}
        <input
          ref={albumInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            void handleAlbumFile(file)
          }}
        />
        <canvas ref={canvasRef} className="hidden" />
      </div>
    </Sheet>
  )
}
