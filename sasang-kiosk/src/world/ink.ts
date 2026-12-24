/**
 * 먹 초상 엔진 — 카메라 한 장면(또는 준비된 초상)을 붓으로 그린 듯한 먹 그림으로 바꾼다.
 *
 *  1 roi    얼굴을 기준으로 잘라 온다(얼굴 반폭 = 1). 사람만 남기고 배경은 한지로 비운다
 *  2 zone   얼굴 메시로 "어디가 눈·코·입이고 어디가 살인지"를 같은 자리에 그려 둔다
 *  3 flow   밝기 기울기에서 붓이 흐를 방향을 구하고 고르게 편다
 *  4 fbl    흐름을 따라 뭉개 모공·잡티를 지운다(경계는 남는다)
 *  5 dog    흐름과 직각으로 어두운 골을 찾는다 → 획의 자리
 *  6 paint  골을 흐름 따라 이어 획으로, 넓은 면은 담묵·중묵·농묵으로. 살은 비우고 머리는 붓결을 살린다
 *
 * 결과(RGBA8 + 밉맵): R 먹 농도 ÷ 1.6 · G 빛 부조의 밝기 · B 사람 · A 붓결
 * 원본 사진은 이 과정이 끝나면 어디에도 남지 않는다.
 */
import { bindTex, freeTarget, params, program, target, type GL, type Prog, type Target } from './gl'
import { VS_FULL } from './shaders'

/** 초상 영역(얼굴 단위): x0, y0, 폭, 높이 */
export const ROI = [-2.4, -2.75, 4.8, 5.6] as const
/** 실시간 / 채록 해상도 */
const LIVE = [576, 672] as const
export const FINE = [1152, 1344] as const

export interface InkSource {
  /** 논리 px → 영상 uv: u = ax·x + bx, v = cy·y + dy */
  ax: number; bx: number; cy: number; dy: number
  /** 얼굴 중심·반폭(논리 px)·기울기(rad) */
  x: number; y: number; s: number; roll: number
  /** 밝기 맞춤 */
  expo: number
  /** 영상 화소 / 논리 px (밉 단계 계산용) */
  dens: number
}

const HEAD = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o;
`
const DIR = `
vec2 gradDir(vec4 f){ vec2 v=f.xy*2.-1.; float a=atan(v.y,v.x)*.5; return vec2(cos(a),sin(a)); }
`
const FS_ROI = `${HEAD}
uniform sampler2D uSrc,uSeg; uniform vec4 uMap,uFace,uRoi,uK; // K: 노출, 밉, 분리(0 없음·1 마스크·2 알파), 화소/단위
float lum(vec2 uv,float l){ return dot(textureLod(uSrc,uv,l).rgb,vec3(.52,.40,.08)); }
void main(){
  vec2 q=uRoi.xy+vUv*uRoi.zw; float c=cos(uFace.w),s=sin(uFace.w); vec2 p=uFace.xy+vec2(c*q.x-s*q.y,s*q.x+c*q.y)*uFace.z;
  vec2 uv=vec2(uMap.x*p.x+uMap.y,uMap.z*p.y+uMap.w);
  vec2 st=vec2(uMap.x,uMap.z)*uFace.z*.011; // 얼굴 폭에 비례한 이웃 간격
  float l0=lum(uv,uK.y), sum=l0, w=1.;
  for(int i=0;i<8;i++){ float a=float(i)*.7853982; float l=lum(uv+vec2(cos(a),sin(a))*st*(i%2==0?1.:1.5),uK.y); float k=exp(-(l-l0)*(l-l0)*uK.x*uK.x/.006); sum+=l*k; w+=k; }
  float L=sum/w*uK.x, C=lum(uv,uK.y+4.6)*uK.x;
  float m;
  if(uK.z>1.5) m=textureLod(uSrc,uv,uK.y+.6).a;
  else if(uK.z>.5){ m=texture(uSeg,uv).r*2.; float w2=2.; vec2 t=1./vec2(textureSize(uSeg,0)); // 256 마스크의 계단을 편다
    for(int i=0;i<12;i++){ float a=float(i)*.5236, r=i%2==0?.9:1.9, k=i%2==0?1.:.55; m+=texture(uSeg,uv+vec2(cos(a),sin(a))*t*r).r*k; w2+=k; } m/=w2; }
  else m=1.-smoothstep(.78,1.02,length((q-vec2(0.,.15))/vec2(1.95,2.7)));
  m=smoothstep(.30,.72,m);
  o=vec4(min(L,1.),m,min(C,1.),1.);
}`

const VS_ZONE = `#version 300 es
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec2 aUv; uniform vec4 uRoi; out vec2 vT; out vec3 vN;
void main(){ vT=aUv; vN=aN; vec2 u=(aP.xy-uRoi.xy)/uRoi.zw; gl_Position=vec4(u*2.-1.,-aP.z*.25,1.); }`
const FS_ZONE = `#version 300 es
precision highp float; in vec2 vT; in vec3 vN; out vec4 o; uniform sampler2D uZone;
void main(){ vec4 z=texture(uZone,vT); vec3 n=normalize(vN); if(n.z<0.) n=-n;
  float t=.10+.80*pow(clamp((dot(n,vec3(-.459,-.559,.690))+.15)/1.15,0.,1.),1.2)+.14*max(0.,dot(n,vec3(.549,-.1,.829)));
  o=vec4(z.r,z.g,clamp(t,0.,1.),z.b); }`

const FS_FLOW = `${HEAD}
uniform sampler2D uTex; uniform vec2 uPx;
float l(float x,float y){ vec4 t=texture(uTex,vUv+vec2(x,y)*uPx); return mix(1.,t.r,t.g); }
void main(){
  float a=l(-1.5,-1.5),b=l(0.,-1.5),c=l(1.5,-1.5),d=l(-1.5,0.),e=l(1.5,0.),f=l(-1.5,1.5),g=l(0.,1.5),h=l(1.5,1.5);
  vec2 v=vec2(c+2.*e+h-a-2.*d-f,f+2.*g+h-a-2.*b-c)*.25; float m=length(v)+1e-5;
  o=vec4(clamp(vec2(v.x*v.x-v.y*v.y,2.*v.x*v.y)/m*2.,-1.,1.)*.5+.5,min(1.,m*2.),1.);
}`
const FS_BLUR = `${HEAD}
uniform sampler2D uTex; uniform vec2 uDir;
void main(){ vec4 s=texture(uTex,vUv)*.1760; for(int i=1;i<=5;i++){ float x=float(i)*1.5; float w=exp(-x*x/22.); s+=(texture(uTex,vUv+uDir*x)+texture(uTex,vUv-uDir*x))*w*.1760; } o=s/s.a; }`

const FS_FBL = `${HEAD}
uniform sampler2D uTex,uFlow; uniform vec2 uPx; uniform vec2 uA; // 0 흐름 방향·1 직각, 간격
${DIR}
void main(){
  vec4 c=texture(uTex,vUv); vec2 g=gradDir(texture(uFlow,vUv)); vec2 d=(uA.x>.5?g:vec2(-g.y,g.x))*uPx*uA.y;
  float s=c.r,w=1.; float k=uA.x>.5?260.:120.;
  for(int i=1;i<=5;i++){ float x=float(i); float gs=exp(-x*x/(uA.x>.5?8.:18.));
    float a=texture(uTex,vUv+d*x).r,b=texture(uTex,vUv-d*x).r; float wa=gs*exp(-(a-c.r)*(a-c.r)*k),wb=gs*exp(-(b-c.r)*(b-c.r)*k); s+=a*wa+b*wb; w+=wa+wb; }
  o=vec4(s/w,c.gba);
}`
const FS_DOG = `${HEAD}
uniform sampler2D uTex,uFlow; uniform vec2 uPx; uniform float uW; // 획 굵기(화소)
${DIR}
void main(){
  vec4 c=texture(uTex,vUv); vec2 g=gradDir(texture(uFlow,vUv))*uPx; float a=c.r*1.,wa=1.,b=c.r,wb=1.;
  for(int i=1;i<=7;i++){ float x=float(i)*uW*.62; vec4 p=texture(uTex,vUv+g*x),q=texture(uTex,vUv-g*x); float s=mix(.92,p.r,p.g)+mix(.92,q.r,q.g);
    float k1=exp(-x*x/(2.*uW*uW)),k2=exp(-x*x/(2.*uW*uW*2.9)); a+=s*k1; wa+=2.*k1; b+=s*k2; wb+=2.*k2; }
  o=vec4(c.rgb,clamp((b/wb-a/wa)*4.+.5,0.,1.));
}`
const FS_PAINT = `${HEAD}
uniform sampler2D uTex,uFlow,uZone,uNoise; uniform vec2 uPx; uniform vec4 uRoi,uMap,uFace; uniform vec2 uW; // 화소 배율, 시드
${DIR}
void main(){
  vec2 q=uRoi.xy+vUv*uRoi.zw; vec4 c=texture(uTex,vUv), z=texture(uZone,vUv);
  // 흐름을 따라 걸으며 획을 잇고, 같은 길의 결을 모은다(마른 붓)
  float D=(c.a-.5)*.25, w=1., br=0., bw=0.; vec2 nq=q*.62+uW.y;
  for(int sg=0;sg<2;sg++){ vec2 p=vUv, pd=vec2(0.); float s=sg==0?1.:-1.;
    for(int i=1;i<=9;i++){ vec2 g=gradDir(texture(uFlow,p)); vec2 t=vec2(-g.y,g.x)*s; if(dot(t,pd)<0.) t=-t; pd=t; p+=t*uPx*uW.x*1.25;
      float k=exp(-float(i*i)/34.); D+=(texture(uTex,p).a-.5)*.25*k; w+=k; br+=texture(uNoise,(uRoi.xy+p*uRoi.zw)*1.35+uW.y).g; bw+=1.; } }
  D/=w; br/=bw; br=clamp((br-.5)*3.4+.5,0.,1.);
  vec4 n1=texture(uNoise,q*.21+uW.y), n2=texture(uNoise,q*.9);
  // 결이 뚜렷한 곳(머리·주름)에서만 마른 붓, 고른 면은 번짐
  vec2 fv=texture(uFlow,vUv).xy*2.-1.; br=mix(clamp((n1.r*.6+n2.r*.4-.5)*1.8+.62,0.,1.),br,smoothstep(.02,.10,length(fv)));
  float L=c.r, m=c.g, C=c.b;
  float skin=z.g, feat=z.r, neck=0.;
  // 살: 큰 음영만 남기고 비운다
  float x=mix(L,L*.62+C*.38,.5); x=mix(x,1.-(1.-x)*.70,skin*(1.-feat*.85));
  x+=(n1.g-.5)*.10+(n2.g-.5)*.05;
  float w1=1.-smoothstep(.50,.74,x), w2=1.-smoothstep(.27,.47,x), w3=1.-smoothstep(.10,.27,x);
  // 붓자국 가장자리에 먹이 고인다
  float pool=exp(-pow((x-.36)/.035,2.))*.05+exp(-pow((x-.185)/.03,2.))*.07;
  float wash=.15*w1+.30*w2+.78*w3+pool;
  // 살의 담묵: 빛을 등진 볼·턱 밑·콧날에만 엷게
  wash+=skin*(1.-feat*.6)*(.17*smoothstep(.60,.16,z.b+(n1.r-.5)*.16)+.13*smoothstep(.62,.30,L*.6+C*.4+(n2.g-.5)*.06));
  // 머리·짙은 옷: 마른 붓결로 한지가 비친다
  float dry=smoothstep(.62,.14,x)*(1.-skin*.8)*(1.-feat); wash*=mix(1.,.42+.86*br,dry*.86);
  // 머릿결: 빛이 스친 가닥은 한지로 남긴다
  wash*=1.-dry*.62*smoothstep(.0035,.020,-D+(br-.5)*.006);
  // 옷은 백묘처럼 비우며 아래로 흐려진다
  float cloth=smoothstep(1.35,2.05,q.y+abs(q.x)*.18)*(1.-skin); wash*=1.-cloth*.52;
  // 획
  float lo=mix(.0085,.0215,skin*(1.-feat)); float hi=lo+mix(.026,.050,skin*(1.-feat));
  float ln=smoothstep(lo,hi,D+(br-.5)*.007); ln*=mix(1.,.34,skin*(1.-feat)); ln*=.82+.36*n1.r;
  // 사람의 윤곽선(배경이 밝아도 끊기지 않게)
  float mx=texture(uTex,vUv+vec2(uPx.x*uW.x*1.6,0.)).g-texture(uTex,vUv-vec2(uPx.x*uW.x*1.6,0.)).g, my=texture(uTex,vUv+vec2(0.,uPx.y*uW.x*1.6)).g-texture(uTex,vUv-vec2(0.,uPx.y*uW.x*1.6)).g;
  float edge=smoothstep(.16,.62,length(vec2(mx,my)))*(.25+.75*smoothstep(.30,.75,n1.b))*(1.-skin)*(1.-smoothstep(.45,.75,L)*.35)*smoothstep(.40,.60,C); // 머리처럼 이미 짙은 곳은 테를 두르지 않는다
  float ink=wash+ln*.95*(1.-wash*.35)+edge*.34;
  // 아래와 옆은 물에 풀리듯 사라진다
  float fade=1.-smoothstep(1.60,2.72,q.y+(n1.r-.5)*.9+abs(q.x)*.12); fade*=1.-smoothstep(1.95,2.36,abs(q.x)+(n1.g-.5)*.35); fade*=smoothstep(-2.75,-2.6,q.y);
  // 영상이 끝나는 곳은 선을 긋지 않고 물에 풀리듯 비운다
  float cr=cos(uFace.w),sr=sin(uFace.w); vec2 fp=uFace.xy+vec2(cr*q.x-sr*q.y,sr*q.x+cr*q.y)*uFace.z, iu=vec2(uMap.x*fp.x+uMap.y,uMap.z*fp.y+uMap.w); iu=min(iu,1.-iu);
  fade*=smoothstep(.0,.11,iu.x+(n1.b-.5)*.05)*smoothstep(.0,.11,iu.y+(n1.b-.5)*.05);
  ink*=smoothstep(.12,.62,m+(n2.r-.5)*.25)*fade;
  // 빛 부조: 사진의 명암에 메시의 입체를 더한다
  float t=clamp(L*.80+(L-C)*.95+.02,0.,1.); t=mix(t,t*.55+z.b*.52,skin*.72); t=pow(clamp(t,0.,1.),1.45); t*=1.-clamp(ln*1.1,0.,1.)*.75;
  o=vec4(clamp(ink/1.6,0.,1.),clamp(t*m*fade,0.,1.),m*fade,br);
}`

export interface InkSlot { t: Target; live: boolean }

export class InkEngine {
  private gl: GL
  private P: Record<'roi' | 'zone' | 'flow' | 'blur' | 'fbl' | 'dog' | 'paint', Prog>
  private sets = new Map<string, { a: Target; b: Target; f1: Target; f2: Target; z: Target }>()
  private seg: WebGLTexture
  private hasSeg = false
  private noise: WebGLTexture
  private zone: WebGLTexture

  constructor(gl: GL, noise: WebGLTexture, zone: WebGLTexture) {
    this.gl = gl
    this.noise = noise
    this.zone = zone
    const mk = (fs: string, n: string, vs = VS_FULL) => program(gl, vs, fs, n)
    this.P = { roi: mk(FS_ROI, 'roi'), zone: mk(FS_ZONE, 'zone', VS_ZONE), flow: mk(FS_FLOW, 'flow'), blur: mk(FS_BLUR, 'blur'), fbl: mk(FS_FBL, 'fbl'), dog: mk(FS_DOG, 'dog'), paint: mk(FS_PAINT, 'paint') }
    this.seg = gl.createTexture()!
    this.clearSeg()
  }

  /** 결과를 담을 자리. 밉맵이 있어 작게 줄이거나 번지게 할 때도 매끈하다 */
  slot(live: boolean): InkSlot {
    const gl = this.gl, [w, h] = live ? LIVE : FINE, t = target(gl, w, h, false)
    gl.bindTexture(gl.TEXTURE_2D, t.tex)
    gl.generateMipmap(gl.TEXTURE_2D)
    params(gl, gl.LINEAR, gl.CLAMP_TO_EDGE, gl.LINEAR_MIPMAP_LINEAR)
    return { t, live }
  }
  free(s: InkSlot | null) { if (s) freeTarget(this.gl, s.t) }

  /** 사람 분리 마스크(0..1) */
  setSeg(d: Uint8Array, w: number, h: number) {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.seg)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, d)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    params(gl, gl.LINEAR, gl.CLAMP_TO_EDGE)
    this.hasSeg = true
  }
  private clearSeg() { this.setSeg(new Uint8Array([255]), 1, 1); this.hasSeg = false }

  private set(w: number, h: number) {
    const k = `${w}`
    let s = this.sets.get(k)
    if (!s) {
      const gl = this.gl, T = (a: number, b: number) => target(gl, a, b, false)
      s = { a: T(w, h), b: T(w, h), f1: T(w >> 1, h >> 1), f2: T(w >> 1, h >> 1), z: T(w >> 1, h >> 1) }
      this.sets.set(k, s)
    }
    return s
  }

  /** 한 장면을 먹으로 그린다. mesh: 지금 얼굴 메시(살·이목구비 자리) */
  paint(out: InkSlot, src: WebGLTexture, m: InkSource, alpha: boolean, mesh: { vao: WebGLVertexArrayObject; n: number } | null, seed = 0) {
    const gl = this.gl, P = this.P, { w, h } = out.t, S = this.set(w, h), u = w / ROI[2], kx = u / 240
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    const pass = (p: Prog, t: Target, f: () => void) => { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.viewport(0, 0, t.w, t.h); gl.useProgram(p.p); f(); gl.drawArrays(gl.TRIANGLES, 0, 3) }
    gl.bindVertexArray(null)
    let p = P.roi
    pass(p, S.a, () => {
      bindTex(gl, 0, src, p.u('uSrc')); bindTex(gl, 1, this.seg, p.u('uSeg'))
      gl.uniform4f(p.u('uMap'), m.ax, m.bx, m.cy, m.dy); gl.uniform4f(p.u('uFace'), m.x, m.y, m.s, m.roll); gl.uniform4f(p.u('uRoi'), ...ROI)
      gl.uniform4f(p.u('uK'), m.expo, Math.max(0, Math.log2((m.dens * m.s) / u)), alpha ? 2 : this.hasSeg ? 1 : 0, u)
    })
    // 이목구비 자리
    gl.bindFramebuffer(gl.FRAMEBUFFER, S.z.fb); gl.viewport(0, 0, S.z.w, S.z.h); gl.clearColor(0, 0, 0.5, 0); gl.clear(gl.COLOR_BUFFER_BIT)
    if (mesh) {
      gl.useProgram(P.zone.p); bindTex(gl, 0, this.zone, P.zone.u('uZone')); gl.uniform4f(P.zone.u('uRoi'), ...ROI)
      gl.bindVertexArray(mesh.vao); gl.drawElements(gl.TRIANGLES, mesh.n, gl.UNSIGNED_SHORT, 0); gl.bindVertexArray(null)
    }
    const px = (q: Prog, t: Target) => gl.uniform2f(q.u('uPx'), 1 / t.w, 1 / t.h)
    p = P.flow; pass(p, S.f1, () => { bindTex(gl, 0, S.a.tex, p.u('uTex')); gl.uniform2f(p.u('uPx'), 1 / w * Math.max(1, kx), 1 / h * Math.max(1, kx)) })
    p = P.blur
    for (const [i, o, dx, dy] of [[S.f1, S.f2, 1, 0], [S.f2, S.f1, 0, 1]] as const) pass(p, o, () => { bindTex(gl, 0, i.tex, p.u('uTex')); gl.uniform2f(p.u('uDir'), (dx * kx) / S.f1.w, (dy * kx) / S.f1.h) })
    p = P.fbl
    let a = S.a, b = S.b
    for (let k = 0; k < 2; k++) for (const mode of [0, 1]) {
      pass(p, b, () => { bindTex(gl, 0, a.tex, p.u('uTex')); bindTex(gl, 1, S.f1.tex, p.u('uFlow')); px(p, a); gl.uniform2f(p.u('uA'), mode, Math.max(0.8, kx * (mode ? 1 : 1.5))) })
      ;[a, b] = [b, a]
    }
    p = P.dog; pass(p, b, () => { bindTex(gl, 0, a.tex, p.u('uTex')); bindTex(gl, 1, S.f1.tex, p.u('uFlow')); px(p, a); gl.uniform1f(p.u('uW'), Math.max(0.9, 2.1 * kx)) })
    ;[a, b] = [b, a]
    p = P.paint
    pass(p, out.t, () => {
      bindTex(gl, 0, a.tex, p.u('uTex')); bindTex(gl, 1, S.f1.tex, p.u('uFlow')); bindTex(gl, 2, S.z.tex, p.u('uZone')); bindTex(gl, 3, this.noise, p.u('uNoise'))
      px(p, a); gl.uniform4f(p.u('uRoi'), ...ROI); gl.uniform2f(p.u('uW'), Math.max(0.8, kx * 1.6), seed)
      gl.uniform4f(p.u('uMap'), m.ax, m.bx, m.cy, m.dy); gl.uniform4f(p.u('uFace'), m.x, m.y, m.s, m.roll)
    })
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, out.t.tex)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  /** 중간 그림에 남은 얼굴까지 모두 지운다 */
  wipe(slots: (InkSlot | null)[]) {
    const gl = this.gl
    gl.clearColor(0, 0, 0, 0)
    for (const s of this.sets.values()) for (const t of [s.a, s.b, s.f1, s.f2, s.z]) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.clear(gl.COLOR_BUFFER_BIT) }
    for (const s of slots) if (s) { gl.bindFramebuffer(gl.FRAMEBUFFER, s.t.fb); gl.clear(gl.COLOR_BUFFER_BIT); gl.bindTexture(gl.TEXTURE_2D, s.t.tex); gl.generateMipmap(gl.TEXTURE_2D) }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.clearSeg()
  }
}
