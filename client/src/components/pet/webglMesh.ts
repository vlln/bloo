export interface MeshDrawParams {
  // Destination rectangle in virtual 1200x1080 space
  x: number
  y: number
  w: number
  h: number
  // Local pivot in virtual space (before rotation/scale)
  pivotX?: number
  pivotY?: number
  tx?: number
  ty?: number
  rot?: number
  scaleX?: number
  scaleY?: number
  flipX?: boolean
  // Deformation mode: 0 = flat, 1 = sphere, 2 = cone, 3 = hair_wave, 4 = tail_wave
  mode?: 0 | 1 | 2 | 3 | 4
  yaw?: number
  pitch?: number
  curve?: number
  waveAmp?: number
  wavePhase?: number
  hairLag?: number
  alpha?: number
  sheen?: number
}

const VERT_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aUv;

uniform vec2 uViewport;
uniform vec2 uStageScale;
uniform vec2 uStageOffset;

uniform vec4 uRect;       // x, y, w, h in virtual space
uniform vec2 uPivot;      // pivot in virtual space
uniform vec2 uTranslate;  // extra translation in virtual space
uniform float uRot;
uniform vec2 uScale;
uniform float uFlipX;

uniform int uMode;
uniform float uYaw;
uniform float uPitch;
uniform float uCurve;
uniform float uWaveAmp;
uniform float uWavePhase;
uniform float uHairLag;

out vec2 vUv;

void main() {
  vUv = vec2(uFlipX > 0.5 ? 1.0 - aUv.x : aUv.x, aUv.y);

  // Local position inside uRect
  vec2 p = vec2(uRect.x + aUv.x * uRect.z, uRect.y + aUv.y * uRect.w);

  // Apply smooth C-infinity 3D convex delta deformation in virtual space (no clamping/clipping seams)
  if (uMode == 1) {
    // Smooth 3D Convex Head Dome around (515, 385)
    vec2 headCenter = vec2(515.0, 385.0);
    float R = 310.0;
    vec2 d = (p - headCenter) / R;
    float z = exp(-dot(d, d) * 0.95);

    float yawRad = uYaw * (uCurve * 0.0085);
    float pitchRad = uPitch * (uCurve * 0.0065);

    float dx = sin(yawRad) * z * R * 0.62 - (1.0 - cos(yawRad)) * (p.x - headCenter.x) * 0.25;
    float dy = sin(pitchRad) * z * R * 0.48 - (1.0 - cos(pitchRad)) * (p.y - headCenter.y) * 0.18;

    p.x += dx;
    p.y += dy;

    // Optional hair-tip sway + secondary inertia lag on lower portion
    float tip = pow(aUv.y, 1.85);
    p.x += (sin(uWavePhase - aUv.y * 2.0) * uWaveAmp + uHairLag) * tip;
  } else if (uMode == 2) {
    // Smooth 3D Convex Cone Delta for maid dress + attached arms (waist y=560 -> hem y=953)
    float cx = 515.0;
    float v = clamp((p.y - 560.0) / 393.0, 0.0, 1.0);
    float R = mix(110.0, 230.0, v);
    float nx = (p.x - cx) / R;
    float z = exp(-nx * nx * 0.95);

    float yawRad = uYaw * (uCurve * 0.008);
    float pitchRad = uPitch * (uCurve * 0.005);

    float dx = sin(yawRad) * z * R * 0.62 - (1.0 - cos(yawRad)) * (p.x - cx) * 0.22;
    float dy = z * sin(pitchRad) * R * 0.18;

    p.x += dx + sin(uWavePhase - v * 1.6) * uWaveAmp * pow(v, 1.7);
    p.y += dy;
  } else if (uMode == 3) {
    // Back-hair 2D/2.5D ribbon wave + secondary inertia lag (anchored at top v=0)
    float tip = pow(aUv.y, 1.55);
    float nx = (aUv.x - 0.5) * 2.0;
    p.x += (sin(uWavePhase - aUv.y * 2.3) * uWaveAmp + uHairLag) * tip - uYaw * 14.0 * tip;
    p.y += (1.0 - nx * nx) * (-uPitch * 6.0) * tip;
  } else if (uMode == 4) {
    // Whale tail horizontal-to-tip ribbon wave (anchored at root u=0)
    float tip = pow(aUv.x, 1.45);
    p.y += sin(uWavePhase - aUv.x * 2.5) * uWaveAmp * tip;
  }

  // Apply rigid pivot rotation & scale
  vec2 rel = p - uPivot;
  rel *= uScale;
  float c = cos(uRot);
  float s = sin(uRot);
  vec2 rotated = vec2(rel.x * c - rel.y * s, rel.x * s + rel.y * c);
  vec2 virtualPos = uPivot + rotated + uTranslate;

  // Map virtual space -> pixel space -> WebGL NDC (-1..1, Y up)
  vec2 px = virtualPos * uStageScale + uStageOffset;
  vec2 ndc = vec2(
    (px.x / uViewport.x) * 2.0 - 1.0,
    1.0 - (px.y / uViewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uTex;
uniform float uAlpha;
uniform float uSheen;
uniform vec2 uSheenCenter;

out vec4 outColor;

void main() {
  vec4 tex = texture(uTex, vUv);
  if (tex.a < 0.004) discard;
  vec3 rgb = tex.rgb;
  if (uSheen > 0.001) {
    float d = distance(vUv, uSheenCenter);
    float glow = smoothstep(0.55, 0.0, d) * uSheen;
    rgb += vec3(glow) * tex.a;
  }
  outColor = vec4(rgb * uAlpha, tex.a * uAlpha);
}
`

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh)
    gl.deleteShader(sh)
    throw new Error(`Shader compile error: ${info}`)
  }
  return sh
}

export class WebGLMeshRenderer {
  readonly gl: WebGL2RenderingContext
  private program: WebGLProgram
  private vao: WebGLVertexArrayObject
  private indexCount: number
  private textures = new WeakMap<HTMLImageElement, WebGLTexture>()
  private uniforms: Record<string, WebGLUniformLocation | null>

  constructor(canvas: HTMLCanvasElement, gridDiv = 16) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
    })
    if (!gl) throw new Error('WebGL2 unavailable')
    this.gl = gl

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
    const prog = gl.createProgram()!
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`)
    }
    this.program = prog

    // Build reusable gridDiv x gridDiv UV mesh
    const cols = gridDiv + 1
    const verts = new Float32Array(cols * cols * 2)
    let vi = 0
    for (let y = 0; y <= gridDiv; y++) {
      for (let x = 0; x <= gridDiv; x++) {
        verts[vi++] = x / gridDiv
        verts[vi++] = y / gridDiv
      }
    }
    const indices = new Uint16Array(gridDiv * gridDiv * 6)
    let ii = 0
    for (let y = 0; y < gridDiv; y++) {
      for (let x = 0; x < gridDiv; x++) {
        const a = y * cols + x
        const b = a + 1
        const c = a + cols
        const d = c + 1
        indices[ii++] = a
        indices[ii++] = b
        indices[ii++] = c
        indices[ii++] = b
        indices[ii++] = d
        indices[ii++] = c
      }
    }
    this.indexCount = indices.length

    this.vao = gl.createVertexArray()!
    gl.bindVertexArray(this.vao)
    const vbo = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

    const ebo = gl.createBuffer()!
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)
    gl.bindVertexArray(null)

    const names = [
      'uViewport',
      'uStageScale',
      'uStageOffset',
      'uRect',
      'uPivot',
      'uTranslate',
      'uRot',
      'uScale',
      'uFlipX',
      'uMode',
      'uYaw',
      'uPitch',
      'uCurve',
      'uWaveAmp',
      'uWavePhase',
      'uHairLag',
      'uTex',
      'uAlpha',
      'uSheen',
      'uSheenCenter',
    ]
    this.uniforms = {}
    for (const n of names) {
      this.uniforms[n] = gl.getUniformLocation(prog, n)
    }

    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  }

  private getTexture(img: HTMLImageElement): WebGLTexture {
    let tex = this.textures.get(img)
    if (tex) return tex
    const gl = this.gl
    tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    this.textures.set(img, tex)
    return tex
  }

  beginFrame(width: number, height: number, stageScaleX: number, stageScaleY: number, offsetX: number, offsetY: number) {
    const gl = this.gl
    gl.viewport(0, 0, width, height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(this.program)
    gl.bindVertexArray(this.vao)
    gl.uniform2f(this.uniforms.uViewport, width, height)
    gl.uniform2f(this.uniforms.uStageScale, stageScaleX, stageScaleY)
    gl.uniform2f(this.uniforms.uStageOffset, offsetX, offsetY)
    gl.uniform1i(this.uniforms.uTex, 0)
  }

  draw(img: HTMLImageElement | undefined, p: MeshDrawParams) {
    if (!img || !img.complete || !img.naturalWidth) return
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.getTexture(img))
    gl.uniform4f(this.uniforms.uRect, p.x, p.y, p.w, p.h)
    gl.uniform2f(this.uniforms.uPivot, p.pivotX ?? p.x + p.w * 0.5, p.pivotY ?? p.y + p.h * 0.5)
    gl.uniform2f(this.uniforms.uTranslate, p.tx ?? 0, p.ty ?? 0)
    gl.uniform1f(this.uniforms.uRot, p.rot ?? 0)
    gl.uniform2f(this.uniforms.uScale, p.scaleX ?? 1, p.scaleY ?? 1)
    gl.uniform1f(this.uniforms.uFlipX, p.flipX ? 1.0 : 0.0)
    gl.uniform1i(this.uniforms.uMode, p.mode ?? 0)
    gl.uniform1f(this.uniforms.uYaw, p.yaw ?? 0)
    gl.uniform1f(this.uniforms.uPitch, p.pitch ?? 0)
    gl.uniform1f(this.uniforms.uCurve, p.curve ?? 26)
    gl.uniform1f(this.uniforms.uWaveAmp, p.waveAmp ?? 0)
    gl.uniform1f(this.uniforms.uWavePhase, p.wavePhase ?? 0)
    gl.uniform1f(this.uniforms.uHairLag, p.hairLag ?? 0)
    gl.uniform1f(this.uniforms.uAlpha, p.alpha ?? 1)
    gl.uniform1f(this.uniforms.uSheen, p.sheen ?? 0)
    gl.uniform2f(this.uniforms.uSheenCenter, 0.5 - (p.yaw ?? 0) * 0.22, 0.45 - (p.pitch ?? 0) * 0.18)
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0)
  }

  dispose() {
    this.gl.deleteVertexArray(this.vao)
    this.gl.deleteProgram(this.program)
  }
}
