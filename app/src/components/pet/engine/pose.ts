export const neutralExpression = {
  smile: 0, happy: 0, curious: 0, shy: 0, sad: 0, focused: 0,
}
Object.freeze(neutralExpression)

// Each tick starts with a fresh pose. Motion layers add offsets in place,
// then the renderer reads the completed frame without owning any of it.
export function createPose() {
  return {
    frame: 0,
    waveWeight: 1,
    waveBeat: 0,
    waveBend: 0,
    waveDrop: 0,

    expression: neutralExpression,
    blink: 0,
    wink: 0,
    spiral: 0,
    spin: 0,
    yawn: 0,
    brace: 0,
    side: 0,
    sleepy: false,
    prone: 0,
    listening: 0,
    nuzzle: 0,
    breathing: 0,
    bubble: 0,
    pop: 0,
    zzz: 0,
    blush: 0.82,
    cheekPress: 0,
    leftCheek: 0,
    rightCheek: 0,
    // Opening and width. Curious and surprised share the non-grinning
    // action channel, but only surprise uses the round texture.
    mouth: 0,
    mouthWidth: 1,
    mouthRound: 0,
    mouthCurious: 0,
    gazeX: 0,
    gazeY: 0,
    headX: 0,
    headY: 0,
    headYaw: 0,
    nod: 0,
    tilt: 0,
    curl: 0,
    flutter: 0,
    fin: 0,
    finSide: 0,
    leftFin: 0,
    rightFin: 0,

    yaw: 0,
    sway: 0,
    stretch: 0,
    lift: 0,
    turn: 0,
    transfer: 0,
    counterbalance: 0,
    neckYaw: 0,
    upperYaw: 0,
    chestYaw: 0,
    chestPitch: 0,
    chestRoll: 0,
    ribYaw: 0,
    waistYaw: 0,
    pelvisYaw: 0,
    pelvisShift: 0,

    shoulder: 0,
    elbow: 0,
    armSwing: 0,
    armOpen: 0,
    freeArm: 0,
    restArm: 0,
    pointSide: 0,
    pointBend: 0,
    reach: 0,
    extension: 0,
    raise: 0,

    contact: 1,
    groundLift: 0,
    stride: 0,
    heading: 0,
    tuck: 0,
    bend: 0,
    spread: 0,
    step: 0,
    kick: 0,
    swingKick: 0,
    swingSpread: 0,

    hem: 0,
    frontHem: 0,
    backHem: 0,
    hemTwist: 0,
    tailSide: 1,
    tailFan: 0,
    tailPitch: 0,
    tailYaw: 0,
    tailBase: 0,
    tailMiddle: 0,
    tailTip: 0,
  }
}

export type PetPose = ReturnType<typeof createPose> & {
  exitFrame?: number
  exitWeight?: number
  anticipate?: number
  lookAcross?: number
  takeover?: number
  lookTakeover?: number
}

// Resolve the face once per frame. A preset takes its share from the
// automatic action, leaving blinks, touch reactions and gaze intact.
export function applyExpression(
  pose: PetPose,
  face: PetPose['expression'],
  actionSmile: number,
  glance: number,
) {
  pose.expression = face
  pose.blush += 0.44 * face.smile + 0.55 * face.happy + 1.1 * face.shy
  pose.blush *= 1 - face.focused
  pose.gazeX += glance * (0.52 * face.shy - 0.34 * face.curious)
  pose.gazeY += glance * (0.42 * face.curious - 0.3 * face.sad - 0.52 * face.shy)

  const weight = face.smile + face.happy + face.curious + face.shy + face.sad + face.focused
  const automatic = Math.max(0, 1 - weight)
  const joy = Math.min(1, face.happy + actionSmile * automatic)
  const smileEyes = joy ** 3 * (1 - glance) + Math.min(1, joy + face.shy) ** 3 * glance
  const eyelid = 0.44 * face.focused + 0.14 * face.sad + 0.32 * face.shy
  pose.blink = Math.max(pose.blink, smileEyes, eyelid)

  const opening = pose.mouth * automatic
  const grin = face.happy + opening * (1 - pose.mouthRound)
  const round = face.curious + opening * pose.mouthRound
  pose.mouth = grin + round
  pose.mouthRound = pose.mouth > 0 ? round / pose.mouth : 0
  pose.mouthCurious = face.curious / Math.max(0.001, round)
}
