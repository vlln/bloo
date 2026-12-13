import * as T from 'three'

// FaceUV is a second, front-only projection authored on the whale in Blender.
const faceShader = `
varying vec2 face;
uniform sampler2D eyes, iris, lids, cheeks, smile, laugh, surprised, crescent;
uniform vec2 gaze;
uniform vec3 joy, detail;
uniform float blink, blush, mouth, wink;
uniform bool sleepy;
vec4 layer(sampler2D image, vec2 uv) {
  return texture2D(image, clamp(uv, .003, .997));
}
vec2 lidAt(float cell, vec2 uv) {
  vec2 offset = vec2(mod(cell, 6.), 5. - floor(cell / 6.));
  return texture2D(lids, (offset + clamp(uv, .015, .985)) / 6.).rg;
}
vec3 paintFace(vec3 color) {
  if (face.x < .075 || face.x > .925 || face.y < .25 || face.y > .76) return color;
  float side = sign(face.x - .5);
  vec2 delta = face - vec2(.5 + side * .174, .582);
  vec2 local = delta * vec2(3.40203,3.29335) + .5;
  vec3 eye = layer(eyes, clamp(local, vec2(.32,.29), vec2(.68,.71))).rgb;
  // Keep the eyelid fixed. Move the pupil inside the crescent and let the
  // reflection follow only part of the way across the cornea.
  vec2 travel = gaze * vec2(.111,.089);
  travel.x -= side * .018 * detail.y;
  float radius = length((local - .5) / vec2(.24,.32));
  float inner = 1. - smoothstep(.44,1.,radius);
  vec2 crescentUV = local - travel * inner - vec2(0.,.0033);
  vec4 lowerIris = layer(iris,crescentUV);
  eye = mix(eye,lowerIris.rgb,lowerIris.a * step(crescentUV.y,.55));
  float pupil = length((local - vec2(.5,.531) - travel) / vec2(.123,.171));
  eye = mix(eye,vec3(.003,.013,.067),.88 * (1. - smoothstep(.75,1.06,pupil)));
  vec2 glintUV = local - travel * (.44 + .31 * joy.z);
  glintUV.y += .042 * detail.x + .072 * detail.z;
  vec4 glint = layer(iris,glintUV);
  eye = mix(eye,glint.rgb,glint.a * step(.55,glintUV.y));
  // A small pool of light stays at the lower lid, inside the eye mask.
  vec2 pool = local - vec2(.5,.315);
  float water = 1. - smoothstep(.012,.04,pool.y - 2.7*pool.x*pool.x);
  float sparkle = length(pool - vec2(side*.09,.028));
  eye = mix(eye,vec3(.37,.76,1.),detail.y * water * .55);
  eye = mix(eye,vec3(1.),detail.y * (1. - smoothstep(.032,.05,sparkle)));
  vec2 uv = delta / vec2(.192,.2304) + .5;
  float closure = max(blink, side * wink);
  // Slant only the upper lid. Keep the eye outline stable as the iris moves.
  float slope = -.22 * detail.y;
  uv.y -= side * (uv.x-.5) * slope * smoothstep(.5,.63,uv.y) * (1.-closure);
  float stepNo = closure * 32.;
  vec2 mask = mix(lidAt(floor(stepNo),uv), lidAt(ceil(stepNo),uv),fract(stepNo));
  vec2 edge = smoothstep(vec2(.45),vec2(.55),mask);
  vec3 navy = vec3(.018,.018,.09);
  vec3 openColor = mix(mix(color,eye,edge.x),navy,edge.y);
  // A resting eyelid bows down slightly. Keep the upward arc for smiles.
  vec2 lid = delta * vec2(side, 1.);
  if (sleepy) lid.y = -(delta.y + .009) * 1.45;
  vec4 closed = layer(crescent,lid*3.53319+.5);
  color = mix(openColor,mix(color,closed.rgb,closed.a),smoothstep(.97,1.,closure));
  vec4 cheek = layer(cheeks,(face-vec2(.5+side*.266,.478))*3.57628+.5);
  color = mix(color,cheek.rgb,min(1.,cheek.a*blush));
  vec2 lip = face-vec2(.5,.475);
  vec2 size = vec2(1. + .18*joy.x, 1. + .6*joy.x + .25*detail.x);
  vec4 lips = layer(smile,lip*3.96291/size+.5);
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
  float automatic = max(0.,1.-dot(joy+detail,vec3(1.)));
  float grin = joy.y + (mouth == 1. ? automatic : 0.);
  float roundness = joy.z + (mouth == 2. ? automatic : 0.);
  float opening = grin + roundness;
  if (opening <= 0.) return closedMouth;
  // Keep the mouth anchored under the nose as the jaw opens.
  vec2 openUV = vec2(lip.x,lip.y / (.16 + .84*opening));
  vec4 wide = layer(laugh,(openUV+vec2(0.,.012))*3.75968+.5);
  vec4 roundLip = layer(surprised,(openUV+vec2(0.,.017))*3.75968+.5);
  vec2 q = (openUV+vec2(0.,.008))/vec2(.038,.029);
  q.x *= 1. + .08 * q.y;
  float oval = length(q);
  float tongue = 1.-smoothstep(-.24,-.035,q.y+.29*q.x*q.x);
  vec3 innerLip = mix(vec3(.34,.032,.04),vec3(.135,.009,.014),smoothstep(-.3,.96,q.y));
  vec3 rose = mix(vec3(.96,.295,.31),vec3(.72,.105,.14),smoothstep(-.64,-.08,q.y));
  vec3 pink = mix(innerLip,rose,tongue*(1.-smoothstep(.7,1.1,abs(q.x))));
  vec3 skin = mix(color,vec3(.49,.085,.06),.19*(1.-smoothstep(.87,1.42,oval)));
  vec3 curious = mix(skin,pink,1.-smoothstep(.93,1.08,oval));
  vec3 rounded = mix(mix(color,roundLip.rgb,roundLip.a),curious,joy.z / max(.001,roundness));
  vec3 openMouth = mix(mix(color,wide.rgb,wide.a),rounded,roundness/opening);
  return mix(closedMouth,openMouth,smoothstep(0.,.4,opening));
}
`

export async function makeMaterial(map) {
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
    blush: { value: 0.82 },
    mouth: { value: 0 },
    gaze: { value: new T.Vector2() },
    joy: { value: new T.Vector3() },
    detail: { value: new T.Vector3() },
  }
  await Promise.all(
    Object.entries(images).map(async ([key, name]) => {
      const texture = await loader.loadAsync('/pet-vrm/' + name + '.png')
      texture.minFilter = T.LinearFilter
      texture.generateMipmaps = false
      if (key !== 'lids') texture.colorSpace = T.SRGBColorSpace
      uniforms[key] = { value: texture }
    }),
  )
  const material = new T.MeshLambertMaterial({ map, vertexColors: true })
  material.onBeforeCompile = (shader) => {
    // At partially covered MSAA pixels keep UVs inside the triangle, even
    // on the thin, nearly edge-on strips along the top of the head.
    for (const stage of ['vertex', 'fragment']) {
      const chunk = 'uv_pars_' + stage
      const source = stage + 'Shader'
      shader[source] = shader[source].replace(
        '#include <' + chunk + '>',
        T.ShaderChunk[chunk].replace(
          'varying vec2 vMapUv;',
          'centroid varying vec2 vMapUv;',
        ),
      )
    }
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader =
      'attribute vec2 faceUV; varying vec2 face;\n' +
      shader.vertexShader.replace(
        '#include <uv_vertex>',
        '#include <uv_vertex>\nface = faceUV;',
      )
    shader.fragmentShader = faceShader + shader.fragmentShader
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
         // Identify the warm face on the base atlas before drawing the eyes.
         float skin = smoothstep(.02, .24, diffuseColor.r - diffuseColor.b);
         diffuseColor.rgb = paintFace(diffuseColor.rgb);`,
      )
      .replace(
        '#include <opaque_fragment>',
        `// The camera is orthographic, so normal.z measures facing in view space.
         float edge = 1. - saturate(normal.z);
         float rim = edge * edge * smoothstep(-.76, .82, dot(normal.xy, vec2(.78, .63)));
         outgoingLight += vec3(.13, .21, .34) * rim;
         // Keep a warm frontal fill on the expression when turning away from the key.
         outgoingLight = mix(outgoingLight, diffuseColor.rgb * vec3(1.07, 1., .96), skin * .79);
         #include <opaque_fragment>`,
      )
  }
  return { material, uniforms }
}

