import * as T from 'three'

// FaceUV is a second, front-only projection authored on the whale in Blender.
const faceShader = `
centroid varying vec2 face;
centroid varying vec4 trim;
centroid varying vec4 surface;
centroid varying float coveredDepth;
centroid varying float hoodShadow;
uniform sampler2D eyes, iris, lids, cheeks, smile, laugh, surprised, crescent;
uniform vec2 gaze, joy;
uniform vec2 dizzy;
uniform vec3 detail;
uniform vec4 mouth;
uniform float blink, blush, wink;
uniform bool sleepy;
uniform bool pickSurface;
// The left/right layers switch UV origins at the nose. Derivatives of
// those UVs would select the coarsest mip along the center of the face.
vec2 faceDx, faceDy;
vec4 layer(sampler2D image, vec2 uv, vec2 scale) {
  return textureGrad(image, clamp(uv, .003, .997), faceDx * scale, faceDy * scale);
}
vec2 lidAt(float cell, vec2 uv) {
  vec2 offset = vec2(mod(cell, 6.), 5. - floor(cell / 6.));
  return texture2D(lids, (offset + clamp(uv, .015, .985)) / 6.).rg;
}
vec3 paintFace(vec3 color) {
  faceDx = dFdx(face);
  faceDy = dFdy(face);
  vec2 pixel = abs(faceDx) + abs(faceDy);
  if (face.x < .075 || face.x > .925 || face.y < .25 || face.y > .76) return color;
  float side = 2. * step(.5, face.x) - 1.;
  vec2 delta = face - vec2(.5 + side * .174, .582);
  float closure = max(blink, side * wink);
  vec2 eyeScale = vec2(3.40203,3.29335);
  vec2 local = delta * eyeScale + .5;
  vec3 eye = layer(eyes, clamp(local, vec2(.32,.29), vec2(.68,.71)), eyeScale).rgb;
  // Keep the eyelid fixed. Move the pupil inside the crescent and let the
  // reflection follow only part of the way across the cornea.
  vec2 travel = gaze * vec2(.111,.089);
  travel.x -= side * .018 * detail.y;
  float radius = length((local - .5) / vec2(.24,.32));
  float inner = 1. - smoothstep(.44,1.,radius);
  vec2 crescentUV = local - travel * inner - vec2(0.,.0033);
  vec4 lowerIris = layer(iris,crescentUV,eyeScale);
  eye = mix(eye,lowerIris.rgb,lowerIris.a * step(crescentUV.y,.55));
  float pupil = length((local - vec2(.5,.531) - travel) / vec2(.123,.171));
  eye = mix(eye,vec3(.003,.013,.067),.88 * (1. - smoothstep(.75,1.06,pupil)));
  vec2 glintUV = local - travel * (.44 + .31 * joy.y);
  glintUV.y += .042 * detail.x + .072 * detail.z;
  // Bias narrow strokes toward the next finer mip at desktop scale.
  // Full-footprint filtering washes out the glint and the one-pixel smile.
  vec2 reflection = vec2(.402,.641);
  glintUV = reflection + (glintUV - reflection) * .89;
  vec4 glint = layer(iris,glintUV,.59*eyeScale);
  eye = mix(eye,vec3(1.),min(1.,glint.a * 1.2) * step(.55,glintUV.y));
  // A small pool of light stays at the lower lid, inside the eye mask.
  vec2 pool = local - vec2(.5,.315);
  float water = 1. - smoothstep(.012,.04,pool.y - 2.7*pool.x*pool.x);
  float sparkle = length(pool - vec2(side*.09,.028));
  eye = mix(eye,vec3(.37,.76,1.),detail.y * water * .55);
  eye = mix(eye,vec3(1.),detail.y * (1. - smoothstep(.032,.05,sparkle)));
  vec2 uv = delta / vec2(.192,.2304) + .5;
  // Slant only the upper lid. Keep the eye outline stable as the iris moves.
  float slope = -.22 * detail.y;
  uv.y -= side * (uv.x-.5) * slope * smoothstep(.5,.63,uv.y) * (1.-closure);
  float stepNo = closure * 32.;
  vec2 mask = mix(lidAt(floor(stepNo),uv), lidAt(ceil(stepNo),uv),fract(stepNo));
  // Keep a pixel of coverage as the far eye foreshortens during a turn.
  float feather = clamp(max(pixel.x, pixel.y) * 46., .05, .42);
  vec2 edge = smoothstep(vec2(.5-feather),vec2(.5+feather),mask);
  // The first atlas cell has flat sides. Use a continuous oval for the
  // open eye, blending back to the painted lids early in a blink.
  float outline = length((uv - vec2(.5,.49)) / vec2(.345,.406));
  float radiusAA = clamp(max(pixel.x, pixel.y) * 10., .008, .23);
  float ovalMask = 1. - smoothstep(1.-radiusAA, 1.+radiusAA, outline);
  edge = mix(vec2(ovalMask, 0.), edge, smoothstep(0., .17, closure));
  vec3 navy = vec3(.018,.018,.09);
  vec3 openColor = mix(mix(color,eye,edge.x),navy,edge.y);
  if (dizzy.x > 0.) {
    vec2 p = delta / .067;
    float radius = length(p);
    float angle = atan(p.y, p.x + .00001) - dizzy.y;
    float gap = abs(fract(radius * 1.83 - angle / 6.283185 + .5) - .5);
    float aa = clamp(pixel.y * 11., .02, .2);
    float stroke = 1. - smoothstep(.18-aa, .18+aa, gap);
    stroke *= 1. - smoothstep(.91, 1., radius);
    stroke = max(stroke, 1. - smoothstep(.06, .18, radius));
    openColor = mix(openColor, mix(color, navy, stroke), dizzy.x);
  }
  // A resting eyelid bows down slightly. Keep the upward arc for smiles.
  vec2 lid = delta * vec2(side, 1.);
  vec4 closed = layer(crescent,lid*3.53319+.5,vec2(3.53319));
  if (sleepy) {
    // Round both ends and keep a full stroke on the foreshortened cheek.
    float u = clamp(lid.x / .053, -1., 1.);
    vec2 arc = vec2(.053 * u, -.024 + .014 * u*u);
    float width = side < 0. ? .015 : .011;
    float aa = clamp(.45 * pixel.y, .001, .008);
    closed = vec4(navy, 1. - smoothstep(width-aa, width+aa, length(lid-arc)));
  }
  color = mix(openColor,mix(color,closed.rgb,closed.a),smoothstep(.97,1.,closure));
  vec4 cheek = layer(cheeks,(face-vec2(.5+side*.266,.478))*3.57628+.5,vec2(3.57628));
  color = mix(color,cheek.rgb,min(1.,cheek.a*blush));
  vec2 lip = face-vec2(.5,.475);
  vec2 size = vec2(1. + .18*joy.x, 1. + .6*joy.x + .25*detail.x);
  size.x = (size.x + .12 * joy.y) * mouth.w;
  vec4 lips = layer(smile,lip*3.96291/size+.5,.6*3.96291/size);
  vec3 closedMouth = mix(color,lips.rgb,lips.a);
  float pursed = detail.y + detail.z;
  if (pursed > 0.) {
    // Morph one stroke from the cat smile to a pout or a short, level lip.
    float width = .062 * size.x * (1.-pursed) + .046 * detail.y + .036 * detail.z;
    float u = min(abs(lip.x) / width,1.);
    float cat = .002 - .038*u + .028*u*u + .017*pow(u,6.);
    float y = cat * size.y * (1.-pursed) + (.012 - .024*u*u) * detail.y;
    float focus = detail.z;
    y += focus * (.001 - .0035*smoothstep(.08,.82,u) + .0015*u*u);
    float line = length(vec2(abs(lip.x)-u*width, lip.y-y));
    float depth = .006 - .0035 * focus * u*u;
    vec3 tint = mix(color, vec3(.49,.088,.067), focus * .19 * (1.-smoothstep(.002,.017,line)));
    vec3 ink = mix(vec3(.39,.04,.04),vec3(.205,.017,.024),focus * smoothstep(-depth,depth,lip.y-y));
    vec3 stroke = mix(tint,ink,1.-smoothstep(depth-.002,depth+.002,line));
    closedMouth = mix(closedMouth,stroke,smoothstep(0.,.25,pursed));
  }
  float opening = mouth.x;
  if (opening <= 0.) return closedMouth;
  // Curiosity keeps the painted double curve of the upper lip. A shallower
  // jaw distinguishes it from laughter without pinching the corners.
  float jaw = opening * (1. - .42 * joy.y);
  vec2 openScale = vec2(1. / mouth.w,1. / (.16 + .84*jaw));
  vec2 openUV = lip * openScale;
  vec4 wide = layer(laugh,(openUV+vec2(0.,.012))*3.75968+.5,3.75968*openScale);
  vec4 roundLip = layer(surprised,(openUV+vec2(0.,.017))*3.75968+.5,3.75968*openScale);
  float surprise = mouth.y * (1. - mouth.z);
  vec3 openMouth = mix(mix(color,wide.rgb,wide.a),mix(color,roundLip.rgb,roundLip.a),surprise);
  return mix(closedMouth,openMouth,smoothstep(0.,.4,opening));
}
`

// One opaque pass keeps the outline and hit testing independent of the wallpaper.
// Blueberry's _SURFACE stores ear, tail, cloth and pleat valley weights.
const surfaceShader = `
  float marine = surface.r + surface.g;
  // The skirt mask also covers the base of the tail.
  float cloth = surface.b * (1. - surface.g);
  float velvet = trim.b * (1. - surface.r) * (1. - skin);
  vec3 lightDir = directionalLights[0].direction;
  vec3 halfDir = normalize(lightDir + vec3(0., 0., 1.));
  float highlight = saturate(dot(normal, halfDir));
  float edge = 1. - saturate(normal.z);
  float rim = smoothstep(-.78, .84, dot(normal.xy, vec2(.78, .63)));
  float fresnel = edge * edge * (.52 + .48 * rim);
  vec3 ice = vec3(.36, .68, 1.);

  // Diffuse fill and a wide satin band across the curved hood.
  float dark = (1. - skin) * (1. - smoothstep(.08, .38, diffuseColor.r));
  outgoingLight = mix(outgoingLight, diffuseColor.rgb, .23 * dark);
  float band = 1. - smoothstep(.01, .35, abs(normal.y - .47 + .09 * normal.x));
  float roll = smoothstep(.05, .9, normal.z - .48 * normal.x);
  outgoingLight += ice * velvet * (.035 * band * roll + .014 * pow(highlight, 5.));
  // A narrow sky reflection follows the dark silhouette, even on the
  // shadowed side of the curl and feet. Fade it into the softer fabric.
  // The thin curl and fins cover fewer pixels across the same normal arc.
  float narrow = max(trim.a * velvet, surface.g);
  float sky = smoothstep(.50 - .26 * narrow, .94, edge);
  outgoingLight += ice * dark * (.23 * fresnel + .18 * sky) * (1. - .5 * cloth);

  // The continuous fold shading follows the rest mesh through every pose.
  outgoingLight *= 1. - .22 * surface.a;
  outgoingLight += ice * cloth * (.016 * edge + .006 * highlight);
  // Relief on the blue embroidery only. The slope is in screen pixels,
  // so the thread edge stays narrow even in a close-up.
  vec2 atlas = vMapUv * vec2(2048., 2560.);
  vec2 inside = step(vec2(728., 480.), atlas) * step(atlas, vec2(845., 581.));
  float thread = inside.x * inside.y * smoothstep(.05, .24, diffuseColor.b - diffuseColor.r);
  vec2 slope = vec2(dFdx(thread), dFdy(thread));
  float ridge = clamp(dot(-slope, lightDir.xy), -.45, .45);
  outgoingLight += thread * (.09 * pow(highlight, 8.) + .18 * ridge);

  // A cool grazing reflection with a smaller wet highlight on fins.
  float coat = .056 * pow(highlight, 10.) + .38 * surface.g * pow(highlight, 80.);
  outgoingLight += marine * (ice * (.29 * fresnel + .05 * edge) + coat);
  // Warm wrap at the cheeks, keeping the painted eyes and mouth crisp.
  float wrap = 1. - smoothstep(-.4, .7, dot(normal, lightDir));
  vec3 warm = diffuseColor.rgb * vec3(1.07, 1., .96);
  warm *= mix(vec3(1.), vec3(1.04, .945, .936), wrap);
  outgoingLight = mix(outgoingLight, warm, skin * .84);
  // The hood shades the collar and sleeves as it settles onto the palms.
  outgoingLight *= mix(vec3(1.), vec3(.15, .12, .26), hoodShadow);
  #include <opaque_fragment>
`

export async function makeMaterial(map, textures) {
  // The small UV islands on the curl and hood share an atlas with the white
  // apron. Coarser mip levels mix those colors along the seams.
  map.generateMipmaps = false
  map.minFilter = T.LinearFilter
  const loader = new T.TextureLoader()
  const images = {
    eyes: 'Base',
    iris: 'Iris',
    lids: 'Eyelids',
    cheeks: 'Blush',
    smile: 'Smile',
    laugh: 'Happy',
    surprised: 'Surprise',
    crescent: 'Closed',
  }
  const uniforms = {
    blink: { value: 0 },
    wink: { value: 0 },
    sleepy: { value: false },
    pickSurface: { value: false },
    proneRest: { value: 0 },
    blush: { value: 0.82 },
    mouth: { value: new T.Vector4() },
    gaze: { value: new T.Vector2() },
    dizzy: { value: new T.Vector2() },
    joy: { value: new T.Vector2() },
    detail: { value: new T.Vector3() },
  }
  await Promise.all(
    Object.entries(images).map(async ([key, name]) => {
      const texture = await loader.loadAsync('/pet-vrm/' + name + '.png')
      textures.add(texture)
      // Only lids share an atlas. Other layers can be prefiltered independently.
      texture.generateMipmaps = key !== 'lids'
      texture.minFilter = texture.generateMipmaps ? T.LinearMipmapLinearFilter : T.LinearFilter
      if (key !== 'lids') texture.colorSpace = T.SRGBColorSpace
      uniforms[key] = { value: texture }
    }),
  )
  const material = new T.MeshLambertMaterial({ map, vertexColors: true })
  material.onBeforeCompile = (shader) => {
    // Keep MSAA edge samples inside the same triangle for both light and color.
    for (const stage of ['vertex', 'fragment']) {
      const source = stage + 'Shader'
      for (const attribute of ['uv', 'normal', 'color']) {
        const chunk = attribute + '_pars_' + stage
        shader[source] = shader[source].replace(
          '#include <' + chunk + '>',
          T.ShaderChunk[chunk].replaceAll('varying ', 'centroid varying '),
        )
      }
    }
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader =
      `attribute vec2 faceUV;
       attribute vec4 _trim;
       attribute vec4 _surface;
       centroid varying vec2 face;
       centroid varying vec4 trim;
       centroid varying vec4 surface;
       centroid varying float coveredDepth;
       centroid varying float hoodShadow;
       uniform float proneRest;
       ` +
      shader.vertexShader
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
           face = faceUV;
           trim = _trim;
           surface = _surface;
           // The tail and hood islands touch here. Keep the tail's linear
           // filter footprint inside its last cyan row in the source atlas.
           vec2 texel = vMapUv * vec2(2048., 2560.);
           if (surface.g > .9 && abs(texel.x - 1531.) < 6. && abs(texel.y - 354.) < 2.)
             vMapUv.y = min(vMapUv.y, 353.4 / 2560.);`,
        )
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
           hoodShadow = 0.;
           if (proneRest > 0.) {
             vec3 p = (modelMatrix * vec4(transformed, 1.)).xyz;
             float belowHead = 1. - smoothstep(.15, .38, p.y);
             float underHood = 1. - smoothstep(.2, .42, p.x);
             // In bind space the palms are beyond the ends of the sleeves.
             float palm = smoothstep(.36, .45, abs(position.x));
             hoodShadow = proneRest * belowHead * underHood * (1. - _trim.b) * (1. - .55 * palm);
           }
           coveredDepth = gl_Position.z / gl_Position.w;`,
        )
    shader.fragmentShader = faceShader + shader.fragmentShader
      .replace(
        '#include <map_fragment>',
        `// In this orthographic pass, use depth inside the covered triangle.
         // Extrapolation to the pixel center lets edge-on cheek triangles
         // appear in front of the fringe as isolated dots during turns.
         gl_FragDepth = .5 + .5 * coveredDepth;
         if (pickSurface) {
           gl_FragColor = vec4(surface.rg, trim.b, 1.);
           return;
         }
         #include <map_fragment>
         // Blueberry's _TRIM.rg are signed distances to the face and fin
         // edges, centered at .5. B selects the head, A shades the fringe.
         // Limit the footprint on triangles seen almost edge-on. Otherwise
         // skin can show through the hood several pixels above the hairline.
         vec2 radius = clamp(.72 * fwidth(trim.rg), .018, .07);
         vec2 coverage = smoothstep(.5-radius, .5+radius, trim.rg);
         float warmth = smoothstep(.02, .24, diffuseColor.r - diffuseColor.b);
         float skin = mix(warmth, coverage.x, trim.b);
         vec3 hood = mix(vec3(.030, .050, .188), vec3(.94), coverage.y);
         vec3 faceColor = vec3(.913, .638, .533) * (1. - .12 * trim.a);
         vec3 head = mix(hood, faceColor, coverage.x);
         diffuseColor.rgb = mix(diffuseColor.rgb, head, trim.b);
         diffuseColor.rgb = mix(diffuseColor.rgb, paintFace(diffuseColor.rgb), skin);`,
      )
      .replace('#include <opaque_fragment>', surfaceShader)
  }
  return { material, uniforms }
}
