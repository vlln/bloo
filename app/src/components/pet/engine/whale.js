import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRMLoaderPlugin } from '@pixiv/three-vrm'

import { makeMaterial } from './shader.js'

// Read the previous pixel only when the GPU has finished. A press needs an
// exact answer immediately, but hover must never stall the rendering loop.
function createHitTest(gl, canvas, hitCursor) {
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
  gl.bufferData(gl.PIXEL_PACK_BUFFER, 4, gl.STREAM_READ)
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
  const pixel = new Uint8Array(4)
  const pending = new T.Vector2()
  let fence = null
  let inside = false
  return (cursor, immediate) => {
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
    if (immediate) {
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      return pixel[3] > 40
    }
    if (fence && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED)
      return inside
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer)
    if (fence) {
      gl.deleteSync(fence)
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixel)
      inside = pixel[3] > 40
      hitCursor.copy(pending)
    }
    pending.copy(cursor)
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    return inside
  }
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
  return ({ x, y }) => {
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
    if (face.y > 0.035 && face.y < 0.32 && Math.abs(face.x) > 0.11)
      return face.x < 0 ? 'leftCheek' : 'rightCheek'
    return 'body'
  }
}

export async function createWhale(canvas) {
  const renderer = new T.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
  })
  const scene = new T.Scene()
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
  window.addEventListener('resize', resize)
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
  ro?.observe(canvas)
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
  const { material, uniforms } = await makeMaterial(mesh.material.map)
  mesh.material = material
  const mixer = new T.AnimationMixer(root)
  const clip = mixer.clipAction(gltf.animations[0]).play()
  const outgoing = mixer.clipAction(gltf.animations[0].clone()).play()
  // Blend against the authored relaxed pose, not the skeleton's bind pose.
  const restClip = T.AnimationUtils.subclip(gltf.animations[0], 'Rest', 0, 2, 30)
  const rest = mixer.clipAction(restClip).play()
  const head = avatar.humanoid.getRawBoneNode('head')
  const chest = avatar.humanoid.getRawBoneNode('chest')
  const hips = avatar.humanoid.getRawBoneNode('hips')
  const waist = avatar.humanoid.getRawBoneNode('spine')
  const upperChest = avatar.humanoid.getRawBoneNode('upperChest')
  const neck = avatar.humanoid.getRawBoneNode('neck')
  const counter = new T.Quaternion()
  const vertical = new T.Vector3(0, 1, 0)
  const horizontal = new T.Vector3(1, 0, 0)
  const offset = new T.Vector3()
  const accent = await new T.TextureLoader().loadAsync('/pet-vrm/Focus.svg')
  accent.colorSpace = T.SRGBColorSpace
  const focus = new T.Sprite(new T.SpriteMaterial({ map: accent, depthWrite: false }))
  focus.scale.setScalar(0.18)
  scene.add(focus)
  const curl = root.getObjectByName('Ahoge_01')
  const tail = [1, 2, 3, 4].map(i => root.getObjectByName('Tail_0' + i))
  const tailRest = tail.map(bone => bone.position.clone())
  const tailReach = [0.009, 0.05, 0.05, 0.032]
  const hem = ['L', 'R'].map(side => root.getObjectByName('Skirt_Side' + side))
  const arms = ['left', 'right'].map((side) => ({
    shoulder: avatar.humanoid.getRawBoneNode(side + 'Shoulder'),
    upper: avatar.humanoid.getRawBoneNode(side + 'UpperArm'),
    elbow: avatar.humanoid.getRawBoneNode(side + 'LowerArm'),
  }))
  const translated = [hips, ...arms.flatMap(({ upper, elbow }) => [upper, elbow])]
  const offsets = translated.map((bone) => bone.position.clone())
  const legs = ['leftUpperLeg', 'rightUpperLeg'].map((name) =>
    avatar.humanoid.getRawBoneNode(name),
  )
  const knees = ['leftLowerLeg', 'rightLowerLeg'].map((name) =>
    avatar.humanoid.getRawBoneNode(name),
  )
  const neutral = legs.map((b) => b.quaternion.clone())
  const hipOrigin = legs.map((b) => b.position.clone())
  const straight = knees.map((b) => b.quaternion.clone())
  const fins = ['EarFin_01L', 'EarFin_01R'].map((name) =>
    root.getObjectByName(name),
  )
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
    ...fins,
    ...arms.flatMap(({ shoulder, elbow }) => [shoulder, elbow]),
  ]
  const pose = animated.map((bone) => bone.quaternion.clone())
  // The asynchronous alpha result belongs to the sampled pointer, which
  // may already have crossed a small fin by the time the GPU replies.
  draw.hitCursor = new T.Vector2()
  const hitTest = createHitTest(renderer.getContext(), canvas, draw.hitCursor)
  function draw(state, cursor, immediate = true) {
    // The original greeting loops over five seconds. Hold a relaxed pose between waves.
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
    const { headX = 0, headY = 0 } = state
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
    for (let i = 0; i < tail.length; i++) {
      // Spread the lateral reach along the curved tail. A hard yaw at
      // the attachment pinches the underside against the skirt.
      tail[i].position.copy(tailRest[i])
      const reach = tailReach[i] * state.counterbalance
      tail[i].position.x -= reach
      tail[i].position.y += 0.34 * reach
      tail[i].position.z -= 0.37 * reach
      // The tail curves upward. Roll moves its distal sections sideways.
      tail[i].rotateZ(sweep[i] * (i === 3 ? 0.42 : 0.86))
      tail[i].rotateX(state.tailPitch * (i === 0 ? 0.14 : 0.39))
      tail[i].rotateY(sweep[i] * (i === 3 ? 0.18 : 0.6))
    }
    head.rotateX(state.nod - 0.035 * headY)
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
      const pointing = side === state.pointSide
      const reach = pointing ? state.extension : 0
      const free = side === -1 ? state.freeArm : 0
      const tuck = state.tuck + reach + 0.57 * free
      const raise = (pointing ? state.raise : 0) + 0.25 * free
      const relax = pointing ? 0 : state.restArm
      // Keep breathing in the loose arm. On the pointing side allow the
      // elbow to soften without carrying the hand up and down.
      const turn = state.turn * (1 - reach)
      const lift = state.shoulder * (1 - 0.9 * reach) - 1.45 * reach * state.stretch
      arms[i].shoulder.rotateZ(side * (lift + raise - relax) + turn)
      // The shoulder's outward axis points down at rest. Ease the elbow
      // away from the apron as that axis rises, before the hand meets the cheek.
      const { x, y, z, w } = arms[i].shoulder.quaternion
      const rise = side * 2 * (x * y + z * w)
      const relaxed =
        (1 - T.MathUtils.smoothstep(rise, -0.27, -0.14)) * (1 - tuck) ** 3
      const open = state.armOpen + 0.56 * reach + 0.41 * free - 0.58 * relax
      arms[i].shoulder.rotateY(side * open + state.armSwing)
      arms[i].upper.position.y += 0.026 * relaxed
      arms[i].upper.position.z -= 0.06 * relaxed + 0.036 * tuck
      arms[i].elbow.position.x -= side * (0.075 * relaxed + 0.045 * tuck)
      const bendArm = pointing ? state.pointBend : 0.52 * relax
      const bendElbow = T.MathUtils.lerp(state.elbow, 0.04, 0.9 * reach)
      arms[i].elbow.rotateZ(side * (bendElbow + bendArm) - turn)
      if (relax) {
        // Let the upper arm drop as the chest unwinds. Rotate in
        // chest space so that the wrist clears the side of the apron.
        counter.setFromAxisAngle(horizontal, 1.8 * relax)
        arms[i].shoulder.quaternion.premultiply(counter)
        offset.set(side * 0.95, 0, 0.34).multiplyScalar(relax)
        counter.copy(arms[i].shoulder.quaternion).invert()
        arms[i].upper.position.add(offset.applyQuaternion(counter))
      }
      if (reach) {
        // Offset the shoulder socket as the ribs turn, leaving the
        // opposite arm free to travel with the upper chest.
        const { shoulder, elbow } = arms[i]
        counter.setFromAxisAngle(vertical, -trunk * reach)
        offset.copy(shoulder.position)
        offset.x -= state.pelvisShift * reach
        offset.applyQuaternion(counter).sub(shoulder.position)
        counter.setFromAxisAngle(vertical, -0.92 * trunk * reach)
        shoulder.quaternion.premultiply(counter)
        counter.copy(shoulder.quaternion).invert()
        arms[i].upper.position.add(offset.applyQuaternion(counter))
        elbow.rotateY(-0.08 * trunk * reach)
      }
    }
    uniforms.blink.value = state.blink
    uniforms.wink.value = state.side * state.wink
    uniforms.sleepy.value = state.sleepy
    uniforms.blush.value = state.blush
    uniforms.mouth.value = state.mouth
    uniforms.gaze.value.set(state.gazeX, state.gazeY).clampScalar(-1, 1)
    const { smile, happy, curious, shy, sad, focused } = state.expression
    focus.visible = focused > 0
    if (focus.visible) {
      // Anchor beside the head in screen space so a turn never hides the stars.
      head.getWorldPosition(focus.position)
      focus.position.x = Math.min(camera.right - 0.1, focus.position.x + 0.475)
      focus.position.y += 0.51
      focus.position.z += 0.65
      focus.material.opacity = focused
    }
    uniforms.joy.value.set(smile, happy, curious)
    uniforms.detail.value.set(shy, sad, focused)
    renderer.render(scene, camera)
    return hitTest(cursor, immediate)
  }
  draw.region = createRegionTest(canvas, camera, head)
  draw.dispose = () => {
    ro?.disconnect()
    window.removeEventListener('resize', resize)
    renderer.dispose()
  }
  return draw
}
