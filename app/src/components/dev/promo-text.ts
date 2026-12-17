import { detectLocale, type UiLocale } from '@/lib/locale'

export const promoLocale = detectLocale

/** 仅开发态宣传片场景的假数据与气泡台词（分镜见仓库根 promo/storyboard.md）。 */
export const promoMessages = {
  zh: {
    tripTitle: '东京行程（下周）',
    tripNotes: '酒店在浅草附近，每晚 800 以内',
    tripArea: '旅行',
    stepFlights: '机票比价',
    stepHotel: '浅草附近订酒店',
    stepDaily: '每日行程草稿',
    tripDelivered: '行程排好了：5 天，浅草住 4 晚，每天不超过 3 个点。',
    whisperDone: '好了。你看看？',
  },
  en: {
    tripTitle: 'Tokyo trip (next week)',
    tripNotes: 'Hotel near Asakusa, under ¥18k a night',
    tripArea: 'Travel',
    stepFlights: 'Compare flights',
    stepHotel: 'Book a hotel near Asakusa',
    stepDaily: 'Draft a day-by-day plan',
    tripDelivered: 'Done: 5 days, 4 nights in Asakusa, no more than 3 stops a day.',
    whisperDone: 'Done. Take a look?',
  },
} satisfies Record<UiLocale, Record<string, string>>
