import { detectLocale, type UiLocale } from '@/lib/locale'
import type { BodyCapabilities } from '@/lib/pet-gateway'

export const petLocale = detectLocale

export const petMessages = {
  zh: { defaultPersonaName: '鲸鱼娘', bubbleHint: '点击回到主窗口', inputPlaceholder: '轻声说一句…', send: '发送' },
  en: { defaultPersonaName: 'Whale Girl', bubbleHint: 'Click to open the main window', inputPlaceholder: 'Say something…', send: 'Send' },
} satisfies Record<UiLocale, Record<string, string>>

export const PET_SUPPORTED_CUES: NonNullable<BodyCapabilities['supportedCues']> = [
  { name: 'wave', category: 'greet', channel: 'body', description: '挥手打招呼' },
  { name: 'hop', category: 'celebrate', channel: 'body', description: '原地小跳庆祝' },
  { name: 'surprise', category: 'alert', channel: 'body', description: '惊讶提醒' },
  { name: 'face_toward', category: 'body', channel: 'body', description: '原地侧身（side: left|right）' },
  { name: 'walk_to', category: 'move', channel: 'body', description: '走到或游到桌面位置（x, y?, space?）' },
  { name: 'point_at', category: 'point', channel: 'body', description: '指向屏幕像素坐标（x, y, stand_at?, look_back_ms?）' },
  { name: 'nod', category: 'ack', channel: 'head', description: '轻点头回应' },
  { name: 'shake_head', category: 'reject', channel: 'head', description: '轻轻摇头' },
  { name: 'expression', category: 'emotion', channel: 'face', description: '独立表情叠加（preset, weight?）' },
  { name: 'tilt_head', category: 'emotion', channel: 'head', description: '歪头倾听（side: left|right）' },
  { name: 'look_at', category: 'gaze', channel: 'gaze', description: '看向指定方向或屏幕坐标（target 或 x, y）' },
  { name: 'set_energy', category: 'emotion', channel: 'energy', description: '调整动作精力与幅度（value: 0..1）' },
]
