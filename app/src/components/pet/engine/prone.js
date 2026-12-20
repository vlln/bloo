import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three'

const { smoothstep, lerp } = MathUtils

// Blueberry's floor clip. Angles are in radians, offsets in model units.
// The head aims in camera space so lowering the torso doesn't bury the face.
export function createPronePose({ root, hips, spine, head, arms, legs, knees, tail, frontHem, fins, mesh, proneRest }) {
  const point = new Vector3()
  const rotation = new Quaternion()
  const face = new Quaternion()
  const faceRotation = new Matrix4()
  const angles = new Euler()
  const [waist, chest, upperChest, neck] = spine
  const chestOrigin = upperChest.position.clone()
  const chestOffset = waist.position.clone().add(chest.position)
  const inverseChest = new Quaternion()
  const headOrigin = head.position.clone()
  const kneeOrigins = knees.map(knee => knee.position.clone())
  const scaled = [root, tail[0], ...knees, ...arms.map(arm => arm.hand)]

  function aim(bone, weight, x, y, z, order = 'XYZ') {
    rotation.setFromEuler(angles.set(x, y, z, order))
    bone.quaternion.slerp(rotation, weight)
  }

  function reset() {
    for (const bone of scaled) bone.scale.setScalar(1)
    mesh.morphTargetInfluences[proneRest] = 0
    upperChest.position.copy(chestOrigin)
    head.position.copy(headOrigin)
    head.matrixAutoUpdate = true
    knees.forEach((knee, i) => knee.position.copy(kneeOrigins[i]))
  }

  function apply({
    prone: time, breathing, nuzzle = 0, listening = 0, headX, headY, headYaw, tilt, nod,
    tailBase = 0, tailTip = 0,
  }) {
    const lean = smoothstep(time, 0.08, 0.68)
    const crouch = smoothstep(time, 0, 0.24) * (1 - smoothstep(time, 0.24, 0.58))
    const reach = Math.sin(Math.PI * lean)
    const settle = smoothstep(time, 0.72, 1)
    const turn = smoothstep(time, 0, 0.55)
    const weight = smoothstep(time, 0, 0.24)
    root.rotation.y *= 1 - weight
    root.rotation.z *= 1 - weight
    root.position.multiplyScalar(1 - weight)
    // Tuck the silhouette inside the fixed 168-point window during the turn.
    root.scale.lerp(point.set(0.872, 0.623, 0.872), lean)
    root.scale.x -= 0.076 * reach
    hips.position.lerp(point.set(0.249, 0.34, -0.24), lean)
    const kneel = smoothstep(time, 0.18, 0.34) * (1 - smoothstep(time, 0.37, 0.44))
    hips.position.y += 0.042 * reach - 0.022 * crouch - 0.031 * kneel
    hips.position.x += 0.072 * reach
    aim(hips, weight, 1.72 * lean, -0.765 * turn, 0, 'YXZ')
    for (const joint of spine) aim(joint, weight, 0, 0, 0)

    // Roll the rib cage towards the supporting arm. Counter both rotations
    // at the neck to keep the cheek in place as the shoulders turn.
    upperChest.position.x -= 0.018 * lean
    upperChest.position.y += 0.057 * lean ** 2
    upperChest.rotateZ(-0.16 * lean ** 3)
    // Local -Z points up once the rib cage is horizontal.
    const support = listening * (0.026 + 0.009 * breathing)
    upperChest.position.z -= support
    // Roll over the planted hand. The nearer (screen-right) mitten sits higher.
    const cheekLift = Math.abs(nuzzle) * (nuzzle < 0 ? 0.02 : 0.009)
    const faceHeight = lerp(0.37, 0.252, settle) + cheekLift + 0.85 * support
    point.set(-0.058 - 0.019 * settle + 0.022 * nuzzle, faceHeight, 0.276 + 0.023 * settle).sub(hips.position)
    const inverse = rotation.copy(hips.quaternion).invert()
    inverseChest.copy(upperChest.quaternion).invert()
    point.applyQuaternion(inverse).sub(chestOffset).sub(upperChest.position)
    head.position.lerp(point.applyQuaternion(inverseChest).sub(neck.position), lean)
    head.position.y += 0.127 * reach
    head.position.z -= 0.033 * reach
    angles.set(0.244 + 0.096 * settle, 0.04 + 0.04 * nuzzle, 0.165 + 0.14 * settle - 0.038 * nuzzle, 'YXZ')
    if (listening) {
      // Follow the gaze from the neck while both palms stay planted.
      angles.x += listening * (0.6 * nod - 0.05 * headY - 0.06)
      angles.y += listening * (0.11 * headX + 0.56 * headYaw)
      angles.z += listening * (0.78 * tilt - 0.03 * headX)
    }
    inverseChest.multiply(inverse)
    face.setFromEuler(angles)
    if (weight < 1) {
      head.quaternion.slerp(inverseChest.multiply(face), weight)
    } else {
      // Cancel the body's nonuniform scale before tilting the head. A local
      // scale after rotation would shear the hood, fins and curl together.
      const size = lerp(1, 0.815, lean)
      point.setScalar(size).divide(root.scale)
      point.subScalar(1).multiplyScalar(smoothstep(time, 0.24, 0.68)).addScalar(1)
      head.matrixAutoUpdate = false
      head.matrix.makeRotationFromQuaternion(inverseChest).scale(point)
        .multiply(faceRotation.makeRotationFromQuaternion(face)).setPosition(head.position)
      head.matrixWorldNeedsUpdate = true
    }
    // Lift the lower fin through the turn.
    fins[1].rotateZ(0.285 * (lean - settle))

    // The corrective shape folds the skirt and fluke. Pressure on the
    // cheeks uses the same two independent morphs as pointer contact.
    mesh.morphTargetInfluences[proneRest] = settle
    const tuck = lean ** 3
    for (let i = 0; i < 2; i++) {
      const near = i === 0
      const side = near ? 1 : -1
      const { shoulder, upper, elbow, hand, restShape } = arms[i]
      // The far palm reaches first. Brace both arms until the legs unfold.
      const plant = smoothstep(time, near ? 0.12 : 0.06, near ? 0.62 : 0.58)
      aim(shoulder, plant, 0, 0, 0)
      if (near) point.set(0.154, 0.135, 0.167)
      else point.set(-0.128, 0.114, 0.184)
      upper.position.lerp(point, plant)
      const brace = plant ** 3 * reach
      const forward = Math.sin(Math.PI * plant)
      const pitch = near ? 0.081 : 0.15
      aim(upper, weight, 0, side * (lerp(-0.52, pitch, plant) - 0.55 * forward),
        side * lerp(-0.7, near ? 1.535 : 1.692, plant), 'ZYX')
      upper.position.x += side * (0.017 * forward + 0.022 * brace)
      upper.position.y -= 0.05 * forward + 0.029 * brace
      upper.position.z += 0.039 * forward
      aim(elbow, plant, 0, 0, near ? -0.46 : -0.36)
      if (support) {
        // Rotate the upper arm down by the chest lift, counter-rotate
        // the forearm and leave the palm planted at its original angle.
        const drop = Math.asin(Math.sin(pitch) - support / Math.abs(elbow.position.x)) - pitch
        upper.rotateY(side * drop)
        elbow.quaternion.premultiply(rotation.setFromEuler(angles.set(0, -side * drop, 0)))
      }
      // The mittens are already round in the mesh (no finger bones). The old
      // nonuniform stretch (y 1.655~1.75, z 1.038~1.268) pulled them into
      // ovals that read as two ellipsoids stuck to the body. Keep X at 1 so
      // the arm length stays rigid (asserted by the rig test), and leave the
      // palm at its natural round scale instead of squeezing it.
      hand.scale.setScalar(1)
      mesh.morphTargetInfluences[restShape] *= 1 - plant

      const leg = legs[i]
      const knee = knees[i]
      leg.rotateX(-0.56 * crouch - 0.08 * reach)
      knee.rotateX(1.12 * crouch - 0.03 * lean)
      leg.position.y -= (near ? 0.089 : 0.144) * tuck
      leg.position.z += (near ? 0.143 : 0.145) * tuck
      if (near) point.set(0.021, -0.039, 0.101)
      else point.set(0.027, -0.27, -0.032)
      knee.position.addScaledVector(point, tuck)
      knee.scale.lerp(point.set(1.22, 1.22, 1.37), tuck)
      aim(frontHem[i], lean, 0.045, 0, 0)
    }

    // Fold the fork above the skirt, clear of the raised cheek.
    tail[0].scale.lerp(point.set(0.66, 0.69, 0.61), turn)
    tail[1].position.lerp(point.set(0.031, 0.007, -0.056), turn)
    tail[2].position.lerp(point.set(0.112, 0.065, -0.094), turn)
    tail[3].position.lerp(point.set(0.06, 0.094, -0.06), turn)
    aim(tail[0], turn, -0.25 * lean, -0.252 * lean + 0.3 * tailBase, 0.15 * lean)
    aim(tail[1], turn, 0.24, 0.735, -0.59)
    aim(tail[2], turn, 0.265, 0.055, -0.46)
    aim(tail[3], turn, 0.18, 0, -0.28)
    // Lift from the joint behind the fork. Bending the two thin lobes
    // separately would fold the corrective shape through itself.
    const lift = smoothstep(time, 0.5, 0.72) * tailTip
    tail[2].quaternion.premultiply(rotation.setFromEuler(angles.set(0, 2.3 * lift, -0.55 * lift)))
    hips.position.y += 0.003 * breathing
  }

  return { apply, reset }
}
