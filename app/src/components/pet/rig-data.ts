/**
 * 桌宠 2.5D 分层 rig 的纯数据：分层坐标、表情部件矩形、道具路径。
 * 坐标基准为 1030×1080 的角色画布，取件口径见 pet/rig/cuts/NOTES.md。
 * 这里只放数据，不放渲染逻辑；改表情/换件只需要动这个文件和 pet-assets。
 */

export type ExpressionKey = 'rest' | 'curious' | 'angry' | 'sad' | 'cry'
export type BrowShape = 'flat_arch' | 'high_arch' | 'angled_down' | 'outer_drop'
export type EyeShape = 'bright_open' | 'narrow_open' | 'happy_arc' | 'closed_line'
export type MouthShape = 'gentle_smile' | 'wavy_closed' | 'open_oval' | 'wide_fang' | 'cry_wide'
export type BaseAction = 'idle_breathe' | 'desk_work' | 'bed_rest' | 'tilt_listen'

export interface LayerSpec {
  key: string
  src: string
  x: number
  y: number
  w: number
  h: number
}

export const RIG_LAYERS: LayerSpec[] = [
  { key: 'back_hair', src: '/pet-assets/layers/01_back_hair.png', x: 127, y: 319, w: 758, h: 588 },
  { key: 'legwear', src: '/pet-assets/layers/02_legwear.png', x: 383, y: 749, w: 265, h: 274 },
  { key: 'footwear', src: '/pet-assets/layers/03_footwear.png', x: 384, y: 743, w: 262, h: 281 },
  { key: 'arm_r', src: '/pet-assets/layers/04_arm_r.png', x: 257, y: 587, w: 206, h: 205 },
  { key: 'arm_l', src: '/pet-assets/layers/05_arm_l.png', x: 567, y: 587, w: 206, h: 205 },
  { key: 'neck', src: '/pet-assets/layers/06_neck.png', x: 480, y: 518, w: 72, h: 92 },
  { key: 'dress', src: '/pet-assets/layers/07_dress.png', x: 280, y: 560, w: 473, h: 393 },
  { key: 'face', src: '/pet-assets/layers/08_face.png', x: 323, y: 168, w: 386, h: 414 },
  { key: 'brow_r', src: '/pet-assets/layers/15_brow_r.png', x: 383, y: 334, w: 78, h: 33 },
  { key: 'headwear', src: '/pet-assets/layers/headband_only.png', x: 259, y: 63, w: 514, h: 269 },
  { key: 'ear_fin', src: '/pet-assets/layers/ear_fin.png', x: 716, y: 344, w: 155, h: 130 },
  { key: 'hairpin', src: '/pet-assets/layers/hairpin.png', x: 704, y: 294, w: 98, h: 106 },
  { key: 'front_hair', src: '/pet-assets/layers/front_hair_no_ahoge.png', x: 267, y: 136, w: 497, h: 551 },
  { key: 'ahoge', src: '/pet-assets/layers/ahoge.png', x: 361, y: 0, w: 164, h: 145 },
  { key: 'tail', src: '/pet-assets/layers/tail.png', x: 600, y: 740, w: 290, h: 178 },
  { key: 'companion', src: '/pet-assets/layers/companion.png', x: -120, y: 750, w: 235, h: 208 },
]

export const PROP_SRCS: Record<string, string> = {
  desk: '/pet-assets/props/desk.png',
  bed: '/pet-assets/props/bed.png',
  megaphone: '/pet-assets/props/megaphone.png',
  mug: '/pet-assets/props/mug.png',
  baton: '/pet-assets/props/baton.png',
}

export type Rect = { x: number; y: number; w: number; h: number }

/**
 * 每种表情的部件矩形。只收渲染器真正读取的条目——加载器按这里的键加载
 * PNG（`expr_<表情>_<部件>.png`），所以表里没有的键不会占内存，反之亦然。
 * 左件不在表里：渲染用右侧件镜像（drawSymmetricGL flipX），左侧 PNG 只存在于
 * pet/rig 档案。rest 的眉眼也不在：rest 睁眼态直接借用 curious 的件。
 */
export const EXPRESSION_META: Record<ExpressionKey, Record<string, Rect>> = {
  rest: {},
  curious: {
    eye_r: { h: 115, w: 107, x: 362, y: 386 },
    iris_r: { h: 105, w: 82, x: 385, y: 396 },
    lash_r: { h: 113, w: 124, x: 339, y: 370 },
    mouth: { h: 66, w: 78, x: 476, y: 489 },
  },
  angry: {
    brow_r: { h: 58, w: 103, x: 374, y: 340 },
    eye_r: { h: 93, w: 110, x: 360, y: 401 },
    iris_r: { h: 94, w: 82, x: 385, y: 402 },
    lash_r: { h: 91, w: 131, x: 344, y: 387 },
    mouth: { h: 81, w: 104, x: 464, y: 483 },
  },
  sad: {
    brow_r: { h: 40, w: 81, x: 385, y: 351 },
    mouth: { h: 28, w: 71, x: 479, y: 508 },
  },
  cry: {
    lash_r: { h: 56, w: 85, x: 384, y: 416 },
    mouth: { h: 97, w: 139, x: 446, y: 472 },
    tears: { h: 313, w: 525, x: 253, y: 453 },
  },
}

/** 每种表情默认的部件组合配方（brow/eye/mouth/tears 开关）。 */
export const PRESET_RECIPES: Record<ExpressionKey, { brow: BrowShape; eye: EyeShape; mouth: MouthShape; tears: boolean }> = {
  rest: { brow: 'flat_arch', eye: 'bright_open', mouth: 'gentle_smile', tears: false },
  curious: { brow: 'high_arch', eye: 'bright_open', mouth: 'open_oval', tears: false },
  angry: { brow: 'angled_down', eye: 'narrow_open', mouth: 'wide_fang', tears: false },
  sad: { brow: 'outer_drop', eye: 'narrow_open', mouth: 'wavy_closed', tears: false },
  cry: { brow: 'outer_drop', eye: 'closed_line', mouth: 'cry_wide', tears: true },
}

/** Solo 检视模式的部件 id → 图像 key 映射。 */
export const SOLO_KEY_MAP: Record<string, string> = {
  brow_flat_arch: 'brow_r',
  brow_high_arch: 'brow_r',
  brow_angled_down: 'expr_angry_brow_r',
  brow_outer_drop: 'expr_sad_brow_r',
  eye_bright_open: 'expr_curious_eye_r',
  iris_bright_open: 'expr_curious_iris_r',
  lash_bright_open: 'expr_curious_lash_r',
  eye_narrow_open: 'expr_angry_eye_r',
  eye_happy_arc: 'expr_rest_happy_lash_r',
  lash_closed_line: 'expr_cry_lash_r',
  mouth_gentle_smile: 'expr_rest_smile_mouth',
  mouth_wavy_closed: 'expr_sad_mouth',
  mouth_open_oval: 'expr_curious_mouth',
  mouth_wide_fang: 'expr_angry_mouth',
  mouth_cry_wide: 'expr_cry_mouth',
  tears_stream: 'expr_cry_tears',
}
