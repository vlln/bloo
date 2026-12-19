import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm'

import { createPronePose } from './prone.js'
import { createSleepEffects } from './sleep-effects.js'
import { makeMaterial } from './shader.js'

// Read the previous pixel asynchronously for small hover movements. A press
// or a large jump needs the current pixel before the native hit area changes.
function createHitTest(gl, canvas, hitCursor) {
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
  gl.bufferData(gl.PIXEL_PACK_BUFFER, 4, gl.STREAM_READ)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  const pixel = new Uint8Array(4)
  const pending = new T.Vector2()
  let fence = null
  let inside = false
  function test(cursor, immediate) {
    const x = Math.floor((cursor.x * canvas.width) / canvas.clientWidth)
    const y =
      canvas.height -
      1 -
      Math.floor((cursor.y * canvas.height) / canvas.clientHeight)
    if (x < 0 || x >= canvas.width || y < 0 || y >= canvas.height) {
      if (fence) gl.deleteSync(fence)
      fence = null
      inside = false
      return false
    }
    // A fast crossing can skip the whole silhouette between two samples.
    // Discard the old coordinate instead of applying its alpha to the new one.
    if (immediate || (fence ? pending : hitCursor).distanceTo(cursor) > 8) {
      if (fence) gl.deleteSync(fence)
      fence = null
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      hitCursor.copy(cursor)
      inside = pixel[3] > 40
      return inside
    }
    if (fence && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED)
      return inside
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
    if (fence) {
      gl.deleteSync(fence)
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixel)
      // A little hysteresis at antialiased edges avoids toggling the
      // native window on every subpixel change of a breathing silhouette.
      inside = pixel[3] > (inside ? 40 : 56)
      hitCursor.copy(pending)
    }
    pending.copy(cursor)
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    return inside
  }
  test.dispose = () => {
    if (fence) gl.deleteSync(fence)
    gl.deleteBuffer(buffer)
  }
  return test
}

// After the alpha test, project the pointer into head space. The fins sit
// near the head pivot, while the cheeks are about 32 cm farther forward.
function createRegionTest(canvas, camera, head) {
  const ray = new T.Raycaster()
  const pointer = new T.Vector2()
  const inverse = new T.Matrix4()
  const point = new T.Vector3()
  function atDepth(z) {
    const { origin, direction } = ray.ray
    return ray.ray.at((z - origin.z) / direction.z, point)
  }
  return ({ x, y }, resting) => {
    pointer.set(
      (2 * x) / canvas.clientWidth - 1,
      1 - (2 * y) / canvas.clientHeight,
    )
    ray.setFromCamera(pointer, camera)
    ray.ray.applyMatrix4(inverse.copy(head.matrixWorld).invert())
    const fin = atDepth(0.03)
    if (Math.abs(fin.x) > 0.416 && fin.y > 0.09 && fin.y < 0.4)
      return fin.x < 0 ? 'leftFin' : 'rightFin'
    const face = atDepth(0.32)
    if (face.y > 0.4) return 'crown'
    // The palms and skirt project onto the cheek plane behind the tilted head.
    if (resting && (face.y < 0.1 || Math.abs(face.x) > 0.364)) return 'body'
    if (face.y > 0.035 && face.y < 0.32 && Math.abs(face.x) > 0.11)
      return face.x < 0 ? 'leftCheek' : 'rightCheek'
    return 'body'
  }
}

export async function createWhale(canvas, options = {}) {
  const renderer = new T.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: options.antialias !== false,
    powerPreference: 'low-power',
  })
  const scene = new T.Scene()
  const textures = new Set()
  try {
    const draw = await buildRig(canvas, renderer, scene, textures)
    const detach = draw.dispose
    draw.dispose = () => {
      detach()
      dispose()
    }
    return draw
  } catch (error) {
    dispose()
    throw error
  }

  function dispose() {
    for (const texture of textures) texture.dispose()
    VRMUtils.deepDispose(scene)
    renderer.dispose()
  }
}

// One translucent footprint per sole. Keep even overlapping shadows below
// the alpha threshold for pointer hits, including during a jump.
function makeShadows(scene, avatar) {
  const size = 64
  const pixels = new Uint8Array(size * size * 4)
  for (let i = 0; i < size * size; i++) {
    const x = ((i % size) + 0.5) * 2 / size - 1
    const y = (Math.floor(i / size) + 0.5) * 2 / size - 1
    pixels.set([255, 255, 255, Math.round(255 * Math.max(0, 1 - x*x - y*y) ** 2)], i * 4)
  }
  const map = new T.DataTexture(pixels, size, size)
  map.magFilter = map.minFilter = T.LinearFilter
  map.needsUpdate = true
  return ['leftFoot', 'rightFoot'].map((name, i) => {
    const bone = avatar.humanoid.getRawBoneNode(name)
    const shadow = new T.Sprite(new T.SpriteMaterial({ map, color: 0x181735, depthWrite: false }))
    scene.add(shadow)
    return (prone) => {
      bone.getWorldPosition(shadow.position)
      const air = T.MathUtils.smoothstep(shadow.position.y, 0.057, 0.165)
      shadow.position.y = 0.003
      shadow.position.z = -0.75
      shadow.scale.set(0.36 + air * 0.1, 0.074 + air * 0.04, 1)
      const contact = T.MathUtils.smoothstep(prone, 0.35, 0.68)
      shadow.position.x = T.MathUtils.lerp(shadow.position.x, i ? -0.19 : 0.33, contact)
      shadow.position.y += (i ? 0 : 0.047) * contact
      shadow.position.z -= contact
      shadow.scale.x = T.MathUtils.lerp(shadow.scale.x, i ? 1.04 : 0.84, contact)
      shadow.scale.y = T.MathUtils.lerp(shadow.scale.y, 0.135, contact)
      // Deepen only after the two footprints have separated.
      const planted = T.MathUtils.smoothstep(prone, 0.68, 0.82)
      shadow.material.opacity = T.MathUtils.lerp(0.08 - 0.06 * air, 0.075, contact) + 0.065 * planted
    }
  })
}

async function buildRig(canvas, renderer, scene, textures) {
  const camera = new T.OrthographicCamera(-0.717, 0.717, 0.956, -0.956, 0.1, 10)
  camera.position.set(0, 0.855, 4)
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    renderer.setPixelRatio(2)
    renderer.setSize(w, h, false)
    camera.top = Math.max(0.956, (0.655 * h) / w)
    camera.bottom = -camera.top
    camera.right = (camera.top * w) / h
    camera.left = -camera.right
    camera.updateProjectionMatrix()
  }
  resize()
  const gltf = await new GLTFLoader()
    .register((parser) => new VRMLoaderPlugin(parser))
    .loadAsync('/pet-vrm/Blueberry.vrm')
  const avatar = gltf.userData.vrm
  const root = avatar.scene
  scene.add(root)
  const key = new T.DirectionalLight(0xfff4e6, 2.45)
  key.position.set(-3.8, 5, 5.6)
  scene.add(key, new T.HemisphereLight(0xf2f5ff, 0xc4cafa, 1.49))
  const mesh = root.getObjectByName('Whale')
  if (!mesh.material.map?.image)
    throw new Error('VRM base color texture failed to load')
  mesh.frustumCulled = false
  mesh.geometry.setAttribute('faceUV', mesh.geometry.getAttribute('uv1'))
  const { material, uniforms } = await makeMaterial(mesh.material.map, textures)
  mesh.material.dispose()
  mesh.material = material
  const mixer = new T.AnimationMixer(root)
  const clip = mixer.clipAction(gltf.animations[0]).play()
  const outgoing = mixer.clipAction(gltf.animations[0].clone()).play()
  // Blend against the authored relaxed pose, not the skeleton's bind pose.
  const restClip = T.AnimationUtils.subclip(gltf.animations[0], 'Rest', 0, 2, 30)
  const rest = mixer.clipAction(restClip).play()
  const head = avatar.humanoid.getRawBoneNode('head')
  const shadows = makeShadows(scene, avatar)
  const chest = avatar.humanoid.getRawBoneNode('chest')
  const hips = avatar.humanoid.getRawBoneNode('hips')
  const waist = avatar.humanoid.getRawBoneNode('spine')
  const upperChest = avatar.humanoid.getRawBoneNode('upperChest')
  const neck = avatar.humanoid.getRawBoneNode('neck')
  const counter = new T.Quaternion()
  const vertical = new T.Vector3(0, 1, 0)
  // Bend down and slightly forward so the round hands follow the side pleats.
  const armAxis = new T.Vector3(0, -Math.sin(0.72), -Math.cos(0.72))
  const armAngles = new T.Euler()
  const offset = new T.Vector3()
  const accent = await new T.TextureLoader().loadAsync('/pet-vrm/Focus.svg')
  accent.colorSpace = T.SRGBColorSpace
  const focus = new T.Sprite(new T.SpriteMaterial({ map: accent, depthWrite: false }))
  focus.scale.setScalar(0.18)
  scene.add(focus)
  const curl = root.getObjectByName('Ahoge_01')
  const tail = [1, 2, 3, 4].map(i => root.getObjectByName('Tail_0' + i))
  // Keep the seam fixed. The next three joints sweep an arc from
  // behind the skirt to the side, with the fork facing the viewer.
  const tailArc = [
    null,
    { radius: 0.076, height: 0.023, roll: 0.58, twist: 0.45 },
    { radius: 0.17, height: 0.143, roll: 0.64, twist: -0.13 },
    { radius: 0.078, height: 0.116, roll: 0.30, twist: -0.30 },
  ]
  const skirtPair = panel => ['L', 'R'].map(side => root.getObjectByName('Skirt_' + panel + side))
  const hem = skirtPair('Side')
  const frontHem = skirtPair('Front')
  const backHem = skirtPair('Back')
  function shape(name) {
    const index = mesh.morphTargetDictionary?.[name]
    if (index === undefined) throw new Error('Missing Blueberry shape: ' + name)
    return index
  }
  const leftCheek = shape('CheekPress.Left')
  const rightCheek = shape('CheekPress.Right')
  const arms = ['left', 'right'].map((side) => ({
    restShape: shape(side === 'left' ? 'ArmRest.L' : 'ArmRest.R'),
    shoulder: avatar.humanoid.getRawBoneNode(side + 'Shoulder'),
    upper: avatar.humanoid.getRawBoneNode(side + 'UpperArm'),
    hand: avatar.humanoid.getRawBoneNode(side + 'Hand'),
    elbow: avatar.humanoid.getRawBoneNode(side + 'LowerArm'),
  }))
  const sockets = arms.map(({ upper }) => upper.position.clone())
  const translated = [hips, ...hem, ...arms.map(({ upper }) => upper)]
  const offsets = translated.map((bone) => bone.position.clone())
  const legs = ['leftUpperLeg', 'rightUpperLeg'].map((name) =>
    avatar.humanoid.getRawBoneNode(name),
  )
  const knees = ['leftLowerLeg', 'rightLowerLeg'].map((name) =>
    avatar.humanoid.getRawBoneNode(name),
  )
  const fins = ['EarFin_01L', 'EarFin_01R'].map((name) =>
    root.getObjectByName(name),
  )
  const proneRest = shape('ProneRest')
  const floor = createPronePose({
    root, hips, spine: [waist, chest, upperChest, neck], head, arms, legs, knees, tail, frontHem, fins, mesh,
    proneRest,
  })
  const neutral = legs.map((b) => b.quaternion.clone())
  const hipOrigin = legs.map((b) => b.position.clone())
  const straight = knees.map((b) => b.quaternion.clone())
  // The mixer skips unchanged tracks. Restore its last pose before sampling
  // so breathing and gaze offsets never accumulate on held frames.
  const animated = [
    hips,
    waist,
    upperChest,
    neck,
    chest,
    head,
    curl,
    ...tail,
    ...hem,
    ...frontHem,
    ...backHem,
    ...fins,
    ...arms.flatMap(({ shoulder, upper, elbow }) => [shoulder, upper, elbow]),
  ]
  const pose = animated.map((bone) => bone.quaternion.clone())
  // The asynchronous alpha result belongs to the sampled pointer, which
  // may already have crossed a small fin by the time the GPU replies.
  draw.hitCursor = new T.Vector2()
  const hitTest = createHitTest(renderer.getContext(), canvas, draw.hitCursor)
  // Read Blueberry's ear, tail and head masks at the visible depth,
  // using the same skinning and morphs as the frame.
  const pickTarget = new T.WebGLRenderTarget(1, 1, { samples: 4 })
  const pickCamera = camera.clone()
  const pixel = new Uint8Array(4)
  function pickSurface(point) {
    const x = Math.floor(point.x * canvas.width / canvas.clientWidth)
    const y = Math.floor(point.y * canvas.height / canvas.clientHeight)
    pickCamera.copy(camera).setViewOffset(canvas.width, canvas.height, x, y, 1, 1)
    const previous = renderer.getRenderTarget()
    uniforms.pickSurface.value = true
    try {
      renderer.setRenderTarget(pickTarget)
      renderer.render(scene, pickCamera)
      renderer.readRenderTargetPixels(pickTarget, 0, 0, 1, 1, pixel)
    } finally {
      uniforms.pickSurface.value = false
      renderer.setRenderTarget(previous)
    }
  }
  const effects = createSleepEffects()
  let prone = false
  /** @param {Readonly<import('./pose').PetPose>} state */
  function draw(state, cursor, immediate = true) {
    prone = state.prone > 0
    // The original greeting loops over five seconds. Hold a relaxed pose between waves.
    floor.reset()
    animated.forEach((bone, i) => bone.quaternion.copy(pose[i]))
    translated.forEach((bone, i) => bone.position.copy(offsets[i]))
    clip.time = state.frame / 30
    outgoing.time = (state.exitFrame ?? 0) / 30
    outgoing.weight = state.exitWeight ?? 0
    clip.weight = state.waveWeight * (1 - outgoing.weight)
    rest.weight = (1 - state.waveWeight) * (1 - outgoing.weight)
    mixer.update(0)
    animated.forEach((bone, i) => pose[i].copy(bone.quaternion))
    translated.forEach((bone, i) => offsets[i].copy(bone.position))
    const { headX = 0 } = state
    hips.position.x += state.pelvisShift
    hips.rotateY(state.pelvisYaw)
    waist.rotateY(state.waistYaw)
    const trunk = state.pelvisYaw + state.waistYaw + state.ribYaw + state.upperYaw
    chest.rotateY(state.chestYaw)
    chest.rotateX(state.chestPitch)
    chest.rotateZ(state.chestRoll)
    upperChest.rotateY(state.upperYaw)
    neck.rotateY(state.neckYaw)
    // These joints share one screen-space look angle.
    head.rotateY(0.07 * headX + state.headYaw - trunk - state.neckYaw)
    const sweep = [state.tailBase, state.tailMiddle, state.tailYaw, state.tailTip]
    const signedFan = state.tailFan * state.tailSide * (1 - T.MathUtils.smoothstep(state.prone, 0, 0.255))
    const fan = Math.abs(signedFan)
    // Counter the turn early, then limit the bend in profile.
    const turnBack = 0.82 * Math.tanh(2.4 * (state.yaw + state.pelvisYaw))
    const reach = T.MathUtils.clamp(signedFan - turnBack, -1, 1)
    const pitch = state.tailPitch * (1 - 0.55 * fan) - 0.1 * fan
    for (let i = 0; i < tail.length; i++) {
      const arc = tailArc[i]
      if (arc) {
        // Trade depth for lateral travel at constant segment length.
        const x = arc.radius * reach * (i === 3 ? 0.5 : 0.82)
        tail[i].position.set(-x, arc.height, -Math.sqrt(arc.radius ** 2 - x ** 2))
      }
      // With the tail extended, the same angular swing travels farther.
      const swing = sweep[i] * (1 - 0.72 * fan)
      tail[i].rotateZ((arc?.roll ?? 0) * signedFan + swing * (i === 3 ? 0.42 : 0.86))
      tail[i].rotateX(pitch * (i === 0 ? 0.14 : 0.39))
      tail[i].rotateY((arc?.twist ?? 0) * reach + swing * (i === 3 ? 0.18 : 0.6))
    }
    head.rotateX(state.nod)
    head.rotateZ(-0.017 * headX + state.tilt)
    curl.rotateZ(state.curl)
    // Turn around the feet, which sit forward of the scene origin.
    root.position.x = -0.11 * Math.sin(state.yaw)
    root.position.y = state.lift
    root.rotation.y = state.yaw
    root.rotation.z = state.sway
    root.scale.y = 1 + state.stretch
    for (let i = 0; i < 2; i++) {
      legs[i].quaternion.copy(neutral[i])
      const side = i === 0 ? 1 : -1
      hem[i].rotateZ(side * state.hem)
      frontHem[i].rotateX(-state.frontHem)
      backHem[i].rotateX(state.backHem)
      // Leave the back anchored in yaw where the bow meets the skirt.
      frontHem[i].rotateY(state.hemTwist)
      hem[i].rotateY(state.hemTwist)
      const swing = Math.max(0, side * state.step)
      const bend = state.bend + 0.48 * swing
      const spread = state.spread + (swing ? state.swingSpread : 0) + 0.17 * swing
      const kick = state.kick + (swing ? state.swingKick : 0)
      // Compensate the supporting leg for the hip's rotation and for
      // the rise of a round sole when its knee bends. Model units.
      const thigh = side * state.kick - state.bend
      const shin = side * state.kick + state.bend
      const radiusRise = 0.123 * (1 - Math.cos(thigh)) + 0.013 * (1 - Math.cos(shin))
      const correction = radiusRise + 0.136 * (1 - Math.cos(state.spread))
      const roll = 0.143 * side * Math.sin(state.sway)
      legs[i].position.copy(hipOrigin[i])
      legs[i].position.y += 0.043 * swing - state.contact * (roll + correction + state.groundLift)
      counter.setFromAxisAngle(vertical, -state.pelvisYaw)
      legs[i].position.x -= state.pelvisShift
      legs[i].position.applyQuaternion(counter)
      legs[i].quaternion.premultiply(counter)
      legs[i].rotateZ(side * spread)
      legs[i].rotateX(side * kick - bend)
      knees[i].quaternion.copy(straight[i])
      knees[i].rotateX(2 * bend)
      const flutter = side === 1 ? state.rightFin : state.leftFin
      const clearance = 0.202 - side * fins[i].rotation.z
      fins[i].rotateZ(side * Math.min(flutter, clearance))
      const { shoulder, upper, elbow } = arms[i]
      // The greeting clip slides the socket forward at both ends. Use that
      // track before offsets as a continuous blend, including interrupted clips.
      const lowered = T.MathUtils.smoothstep(upper.position.z, 0.023, 0.19)
      const pointing = side === state.pointSide
      const reach = pointing ? state.extension : 0
      const free = side === -1 ? state.freeArm : 0
      const relax = pointing ? 0 : state.restArm
      const tuck = state.tuck + reach
      const turn = state.turn * (1 - reach)
      const lift = state.shoulder * (1 - 0.9 * reach) - 1.45 * reach * state.stretch
      const raise = pointing ? state.raise : 0
      shoulder.rotateZ(side * (lift + raise) + turn)
      const { x, y, z, w } = shoulder.quaternion
      const rise = side * 2 * (x * y + z * w)
      const relaxed =
        (1 - T.MathUtils.smoothstep(rise, -0.27, -0.14)) * (1 - tuck) ** 3
      shoulder.rotateY(side * (state.armOpen + 0.56 * reach) + state.armSwing)
      upper.position.y += 0.026 * relaxed
      upper.position.z -= 0.06 * relaxed + 0.036 * tuck
      const bendElbow = T.MathUtils.lerp(state.elbow, 0.04, 0.9 * reach)
      elbow.rotateZ(side * (bendElbow + (pointing ? state.pointBend : 0)) - turn)

      // Rebuild the hanging arm from its bind socket. Only the stretched,
      // running and pointing poses need the authored forward reach.
      const stretch = T.MathUtils.smoothstep(state.shoulder, 0.13, 0.45)
      const hang = lowered * (1 - state.tuck) * (1 - reach) * (1 - stretch)
      // Each side flattens against the waist independently and rounds out on lift.
      mesh.morphTargetInfluences[arms[i].restShape] = hang
      if (hang > 0) {
        const skirtClearance = 0.38 * Math.abs(state.chestYaw)
        const swing = skirtClearance + 0.32 * state.shoulder + 0.08 * free
        counter.setFromAxisAngle(vertical, -side * (0.06 + 0.45 * relax))
        shoulder.quaternion.slerp(counter, hang)
        upper.position.lerp(sockets[i], hang)
        upper.position.y += (side * 0.12 * turn - 0.054) * hang
        upper.position.x -= side * 0.036 * hang
        upper.position.z += 0.055 * hang
        counter.setFromAxisAngle(armAxis, side * (0.84 - swing))
        upper.quaternion.slerp(counter, hang)
        counter.setFromAxisAngle(armAxis, side * (0.39 - state.elbow))
        elbow.quaternion.slerp(counter, hang)
        // Draw just the side fold in under the hand, releasing it on lift.
        hem[i].position.x -= side * 0.037 * hang
      }
      // Keep the shoulder low while the forearm traces the greeting arc.
      if (side === 1) {
        // Bring the waving hand forward to clear the chin in three-quarter view.
        upper.position.y -= 0.085 * state.waveDrop
        upper.rotateY(-0.66 * state.waveDrop)
        upper.rotateZ(-0.38 * state.waveBend - state.waveDrop)
        elbow.rotateZ(state.waveBend)
      }
      // The authored reach slides the arm out of the shoulder. Pull the
      // socket back along the upper arm to keep the elbow and hand on target.
      if (tuck) {
        offset.set(-side * 0.045 * tuck, 0, 0)
        upper.position.add(offset.applyQuaternion(upper.quaternion))
      }
      if (reach) {
        // Offset the shoulder socket as the ribs turn, leaving the
        // opposite arm free to travel with the upper chest.
        counter.setFromAxisAngle(vertical, -trunk * reach)
        offset.copy(shoulder.position)
        offset.x -= state.pelvisShift * reach
        offset.applyQuaternion(counter).sub(shoulder.position)
        counter.setFromAxisAngle(vertical, -0.92 * trunk * reach)
        shoulder.quaternion.premultiply(counter)
        counter.copy(shoulder.quaternion).invert()
        upper.position.add(offset.applyQuaternion(counter))
        elbow.rotateY(-0.08 * trunk * reach)
      }
      const yawn = side === 1 ? state.yawn : 0
      if (yawn) {
        shoulder.quaternion.slerp(counter.identity(), yawn)
        upper.position.lerp(offset.set(0.175, -0.074, 0.099), yawn)
        counter.setFromEuler(armAngles.set(0, -1.72, -0.07, 'YXZ'))
        upper.quaternion.slerp(counter, yawn)
        elbow.quaternion.slerp(counter.setFromEuler(armAngles.set(0, -0.31, 1.17)), yawn)
        mesh.morphTargetInfluences[arms[i].restShape] *= 1 - yawn
      }
      if (state.brace) {
        upper.rotateY(-side * 0.115 * state.brace)
        upper.position.y -= 0.013 * state.brace
        upper.position.z += 0.013 * state.brace
        elbow.rotateY(-side * 0.45 * state.brace)
      }
    }
    if (state.prone) floor.apply(state)
    if (state.pop) curl.rotateZ(0.15 * Math.sin(3 * Math.PI * state.pop) * (1 - state.pop))
    uniforms.proneRest.value = mesh.morphTargetInfluences[proneRest]
    mesh.morphTargetInfluences[leftCheek] = state.leftCheek
    mesh.morphTargetInfluences[rightCheek] = state.rightCheek
    uniforms.blink.value = state.blink
    uniforms.dizzy.value.set(state.spiral, state.spin)
    uniforms.wink.value = state.side * state.wink
    uniforms.sleepy.value = state.sleepy
    uniforms.blush.value = state.blush
    uniforms.mouth.value.set(state.mouth, state.mouthRound, state.mouthCurious, state.mouthWidth)
    uniforms.gaze.value.set(state.gazeX, state.gazeY).clampScalar(-1, 1)
    const { smile, curious, shy, sad, focused } = state.expression
    focus.visible = focused > 0
    if (focus.visible) {
      // Anchor beside the head in screen space so a turn never hides the stars.
      head.getWorldPosition(focus.position)
      focus.position.x = Math.min(camera.right - 0.1, focus.position.x + 0.475)
      focus.position.y += 0.51
      focus.position.z += 0.65
      focus.material.opacity = focused
    }
    uniforms.joy.value.set(smile, curious)
    uniforms.detail.value.set(shy, sad, focused)
    for (const update of shadows) update(state.prone)
    renderer.render(scene, camera)
    const hit = hitTest(cursor, immediate)
    effects.draw(renderer, camera, state)
    return hit
  }
  const region = createRegionTest(canvas, camera, head)
  draw.region = (point, hover = false) => {
    const zone = region(point, mesh.morphTargetInfluences[proneRest] === 1)
    // Keep ordinary hover on the asynchronous path. A folded tail can
    // otherwise start an ear stroke before the user even presses.
    if (hover && !(prone && zone.endsWith('Fin'))) return zone
    pickSurface(point)
    const [ear, tail, head, alpha] = pixel
    if (alpha <= 40) return zone
    if (tail > alpha / 2) return 'tail'
    if (head <= alpha / 2 || (zone.endsWith('Fin') && ear <= alpha / 2)) return 'body'
    return zone
  }
  // Press and double-click need the visible surface from this exact frame.
  draw.pick = (state, point) => draw(state, point, true) ? draw.region(point) : null
  resize()
  // WebKit compiles a separate program for the offscreen color space.
  // Warm it before accepting input so the first press isn't a long hold.
  if (canvas.clientWidth && canvas.clientHeight) pickSurface(draw.hitCursor)
  window.addEventListener('resize', resize)
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
  ro?.observe(canvas)
  draw.dispose = () => {
    ro?.disconnect()
    window.removeEventListener('resize', resize)
    hitTest.dispose()
    pickTarget.dispose()
    effects.dispose()
    mixer.stopAllAction()
    mixer.uncacheRoot(root)
  }
  return draw
}
