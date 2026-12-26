/** GLSL — 좌표는 모두 논리 화면(1080×1920, y 아래 +) */
export const VS_FULL = `#version 300 es
out vec2 vUv;
void main(){ vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2)); vUv=p; gl_Position=vec4(p*2.-1.,0.,1.); }`

const COMMON = `
uniform sampler2D uNoise;
vec4 ns(vec2 p){ return texture(uNoise,p); }
float sdRB(vec2 p, vec2 b, float r){ vec2 q=abs(p)-b+r; return length(max(q,0.))+min(max(q.x,q.y),0.)-r; }
float sat(float x){ return clamp(x,0.,1.); }
`

/** 얼굴 메시 → 초상 텍스처: R 먹, G 앰버 부조, B 덮임, A 격자·랜드마크 */
export const VS_FACE = `#version 300 es
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec2 aUv;
uniform vec3 uRot; // yaw,pitch,roll
uniform vec2 uExt; uniform vec3 uMorph; uniform float uPersp; // sx,taper,sy
out vec3 vN; out vec2 vT; out vec3 vP;
void main(){
  vec3 p=aP, n=aN;
  p.x*=uMorph.x-uMorph.y*p.y*.8; p.y*=uMorph.z; n.x/=max(.4,uMorph.x-uMorph.y*p.y*.8);
  p.z+=.55;
  float c=cos(uRot.x),s=sin(uRot.x); p.xz=vec2(c*p.x+s*p.z,-s*p.x+c*p.z); n.xz=vec2(c*n.x+s*n.z,-s*n.x+c*n.z);
  c=cos(uRot.y);s=sin(uRot.y); p.yz=vec2(c*p.y-s*p.z,s*p.y+c*p.z); n.yz=vec2(c*n.y-s*n.z,s*n.y+c*n.z);
  c=cos(uRot.z);s=sin(uRot.z); p.xy=vec2(c*p.x-s*p.y,s*p.x+c*p.y); n.xy=vec2(c*n.x-s*n.y,s*n.x+c*n.y);
  p.z-=.55;
  vN=n; vT=aUv; vP=p;
  float k=1./(1.-p.z*uPersp);
  gl_Position=vec4(p.x*k/uExt.x, p.y*k/uExt.y, -p.z*.25, 1.);
}`
export const FS_FACE = `#version 300 es
precision highp float;
in vec3 vN; in vec2 vT; in vec3 vP; out vec4 o;
uniform sampler2D uFeat,uShade,uDots; uniform float uT; uniform float uTwinkle;
const vec3 LK=vec3(-.459,-.559,.690), LF=vec3(.549,-.1,.829);
void main(){
  vec4 f=texture(uFeat,vT), h=texture(uShade,vT), d=texture(uDots,vT);
  vec3 n=normalize(vN); if(n.z<0.) n=-n;
  float cav=h.r, mask=h.g;
  float t=.08+.74*pow(clamp((dot(n,LK)+.15)/1.15,0.,1.),1.15)+.16*max(0.,dot(n,LF));
  t*=1.-.5*cav; t*=1.-.12*f.a;
  float sc=f.b, ir=f.g, sp=h.b;
  float side=smoothstep(.62,.12,n.z);
  float ink=.86*pow(clamp((.64-t)/.58,0.,1.),1.38)*smoothstep(-.06,.42,n.z)+.12*cav+.03*side;
  ink=mix(ink,.05+.16*pow(clamp(1.-t,0.,1.),1.5),sc);
  ink=max(ink,f.r*.96); ink=max(ink,ir*.95); ink*=1.-sp*.96;
  float sv=clamp((t-.2)/.7,0.,1.);
  float am=sv*sv;
  float tw=.75+.5*sin(uT*2.3+d.a*40.)*uTwinkle;
  float a=am*.22+d.r*am*1.15*tw;
  float eye=max(sc*.24*d.r, ir>.05 ? .035+.16*exp(-pow((ir-.92)/.06,2.)) : 0.);
  a=mix(a,eye,max(sc,ir)); a*=1.-f.r*.86; a+=sp*.34;
  // 붓선 바깥 가장자리에 가는 금빛(윗눈꺼풀·입선이 어둠에 묻히지 않게)
  a+=smoothstep(.08,.3,f.r)*smoothstep(.62,.3,f.r)*.18;
  o=vec4(ink*mask, clamp(a*mask*.6,0.,1.), mask, (d.g*.55+d.b)*mask);
}`

/** 무대 전체: 방·마루·빛기둥·한지·먹·렌즈·족자 */
export const FS_SET = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform vec4 uView; // 화면px→논리: x0,y0,1/scale,캔버스 높이
uniform float uT;
uniform sampler2D uFiber,uLattice,uBranch,uFace,uInk,uInkB,uStip;
${COMMON}
uniform vec4 uPaper;   // cx,cy,hw,hh
uniform vec4 uPaperB;  // 모서리, 밝기, 창틀, 매화
uniform vec4 uRoom;    // 방 밝기, 마루, 바닥 빛웅덩이, 마루 높이
uniform vec4 uBeam;    // 세기, 반각, x, 내려온 정도
uniform vec4 uFaceA;   // cx,cy,반폭px, 먹 농도
uniform vec4 uFaceB;   // 드러남, 앰버, 격자, 흐림
uniform vec4 uScan;    // y, 세기, 앰버 전환(1=스캔 위쪽 앰버), 되짚음 y
uniform vec4 uInkP;    // 먹 초상 농도, 바뀜(0 앞 그림→1 새 그림), 고개, 초상이 있음
uniform vec4 uRoi;     // 초상 영역(얼굴 단위)
uniform vec4 uRing;    // 세기, 반지름, 눈금 진행, 유리
uniform vec4 uAp;      // 열림(0..1), 있음, 회전, _
uniform vec4 uMag;     // x,y,r,세기
uniform vec4 uMagB;    // 확대, 앰버, 초점, _
uniform vec4 uRoll;    // 족자 축, 비단, 감긴 길이(px), 감긴 정도(0..1)
uniform vec4 uWeave;   // 세 가닥의 먹 실: 설문, 몸, 얼굴의 진행(0..1), 농도
uniform vec3 uWeaveW;  // 세 가닥의 굵기(비중)
uniform vec4 uSpark;   // x,y,크기,세기
uniform vec4 uBlm[10]; uniform vec4 uBlmB[10]; uniform int uNB; // x,y,r,농도 / 진행,시드,진한중심,_
uniform vec4 uRip[4];  // x,y,진행,세기
uniform vec4 uSwal;    // 진행,x,y,_
uniform vec2 uExt;
uniform vec4 uMisc; // 창살, 고른 빛, 진주 초상의 몸(뒤가 비치지 않게), 모임
uniform vec4 uLamp[8]; uniform vec4 uLampG[2];

vec3 ramp(float L){
  vec3 c=mix(vec3(.010,.0085,.0075),vec3(.245,.164,.098),smoothstep(0.,.34,L));
  c=mix(c,vec3(.700,.566,.405),smoothstep(.26,.66,L));
  c=mix(c,vec3(.925,.838,.690),smoothstep(.58,.96,L));
  return mix(c,vec3(1.08,1.02,.90),smoothstep(.95,1.35,L));
}
float sb(float x,float a,float b,float s){ return smoothstep(a-s,a+s,x)*(1.-smoothstep(b-s,b+s,x)); }
vec3 amberCol(float a){ return vec3(1.05,.62,.235)*a+vec3(.35,.34,.26)*a*a; }

vec4 faceAt(vec2 p,float lod){
  vec2 q=(p-uFaceA.xy)/uFaceA.z; vec2 uv=vec2(q.x/uExt.x,q.y/uExt.y)*.5+.5;
  if(uv.x<0.||uv.x>1.||uv.y<0.||uv.y>1.) return vec4(0.);
  return textureLod(uFace,uv,lod);
}
/** 먹 초상: R 농도 G 빛 부조 B 사람 A 붓결. 고개를 돌리면 코가 볼보다 더 움직인다(2.5D) */
vec2 inkUv(vec2 p){
  vec2 q=(p-uFaceA.xy)/uFaceA.z; float e=1.-(q.x*q.x/1.25+(q.y+.05)*(q.y+.05)/2.3);
  q.x-=uInkP.z*(sqrt(max(0.,e))*.34+.10*exp(-(q.x*q.x/.035+(q.y-.12)*(q.y-.12)/.07))-.07);
  return (q-uRoi.xy)/uRoi.zw;
}
/** 밉 단계의 네모가 비치지 않게 네 점을 섞는다 */
vec4 soft(sampler2D t,vec2 uv,float l){
  if(l<.6) return textureLod(t,uv,l); vec2 e=exp2(l)*.5/vec2(textureSize(t,0));
  return (textureLod(t,uv+e*vec2(.9,.35),l)+textureLod(t,uv+e*vec2(-.35,.9),l)+textureLod(t,uv+e*vec2(-.9,-.35),l)+textureLod(t,uv+e*vec2(.35,-.9),l))*.25;
}
vec4 inkAt(vec2 p,float lod){
  vec2 uv=inkUv(p); if(uv.x<0.||uv.x>1.||uv.y<0.||uv.y>1.) return vec4(0.);
  float s=uInkP.y; if(s>=1.) return soft(uInk,uv,lod); if(s<=0.) return soft(uInkB,uv,lod);
  // 앞 그림이 물에 번져 옅어지고, 그 자리에 새 그림이 맺힌다. 이목구비가 일그러지지 않게 자리는 거의 밀지 않는다
  vec4 n=ns(uv*.9+.17); vec2 w=(n.gb-.5)*.010; float g=n.r*.55+length(uv-vec2(.5,.42))*.5;
  float a=1.-smoothstep(g*.55,g*.55+.34,s*1.12), b=smoothstep(g*.6+.18,g*.6+.60,s*1.12);
  vec4 A=soft(uInkB,uv+w*s,lod+5.2*smoothstep(0.,.45,s)), B=soft(uInk,uv+w*(1.-s),lod+5.2*(1.-smoothstep(.42,.96,s)));
  return A*a+B*b;
}
/** 빛 부조를 점묘로: 밝을수록 점이 커진다. 배율과 상관없이 점은 늘 또렷하다 */
float stipple(vec2 p,float t,float k){
  vec4 d=texture(uStip,(p-uFaceA.xy)/uFaceA.z*2.11*k); float r=.16+.66*sqrt(t); float dot_=smoothstep(1.-r,1.-r+.30,d.r);
  float tw=.80+.42*sin(uT*2.3+d.g*40.); return t*.17+dot_*t*1.02*tw;
}

float blooms(vec2 p,vec4 n1,vec4 n2,float fT){
  float D=0.;
  for(int i=0;i<10;i++){ if(i>=uNB) break;
    vec4 b=uBlm[i], c=uBlmB[i]; float R=b.z*max(.001,c.x);
    vec2 q=p-b.xy; float l0=length(q); if(l0>R*1.7+30.) continue;
    vec4 nn=ns(p*.0017+c.y*.37);
    // 닥 섬유를 따라 가늘게 스민다
    float an=atan(q.y,q.x); float fe=ns(vec2(an*.55+c.y,l0*.0009+c.y*.21)).b;
    float ds=l0+(nn.r-.5)*R*.40+(nn.g-.5)*R*.14+(n2.g-.5)*R*.05-(fe-.5)*R*.24*smoothstep(.35,1.,l0/R)+(fT-.2)*R*.08;
    float e=1.-smoothstep(R*.60,R,ds);
    float core=exp(-pow(ds/(R*.46),2.)*c.z);
    float dry=smoothstep(.55,1.,c.x), rim=exp(-pow((ds-R*.90)/(R*.030+1.5),2.))*dry;
    float grain=.84+.32*n2.g;
    D+=b.w*(e*e*(.12+.96*core)+rim*.17)*grain;
  }
  return D;
}

vec3 brass(float a,float h){ // 각도 a, 단면 h(-1..1)
  float e=.5+.5*cos(a*2.+1.1); float s=pow(.5+.5*cos(a-(-2.1)),6.)+.7*pow(.5+.5*cos(a-(.9)),9.)+.25*pow(.5+.5*cos(a*3.+.4),3.);
  float b=sqrt(max(0.,1.-h*h)); vec3 c=mix(vec3(.10,.062,.030),vec3(.56,.385,.195),e*.55+.2*b);
  return c*(.35+.65*b)+vec3(1.,.80,.50)*s*pow(b,3.)*.62;
}

void main(){
  vec2 p=vec2(gl_FragCoord.x,uView.w-gl_FragCoord.y)*uView.z+uView.xy;
  vec4 n1=ns(p*.00061), n2=ns(p*.0047);
  vec2 pc=uPaper.xy, ph=uPaper.zw; float glow=uPaperB.y;
  float d=sdRB(p-pc,ph,uPaperB.x);
  float lit=glow*sat(ph.x*ph.y/90000.);

  /* ── 방 ── */
  float hal=exp(-max(d,0.)/150.)*.55+exp(-max(d,0.)/520.)*.20;
  vec3 col=vec3(.0070,.0078,.0092)*(.5+1.*n1.r)*uRoom.x;
  col+=vec3(.150,.094,.050)*hal*lit*(.55+.6*n1.r);
  float fy=uRoom.w; bool open_=d>-1.; // 한지가 완전히 덮은 자리는 건너뛴다
  if(open_ && uRoom.y>.001 && p.y>fy-2.){
    float z=max(0.,p.y-fy); vec2 vp=vec2(540.,fy-780.);
    float k=(p.x-vp.x)/(p.y-vp.y); float pk=k*7.2+.5; float id=floor(pk); float fr=abs(fract(pk)-.5);
    float dep=900./(p.y-vp.y);
    vec4 gr=ns(vec2(k*2.6+id*.37,dep*.62+id*.21)); float g2=ns(vec2(k*11.,dep*1.7+id*.13)).b;
    float gloss=.55+.55*gr.r+.35*(g2-.5);
    float seam=smoothstep(.492,.478,fr);
    vec2 q=vec2(p.x+(gr.g-.5)*z*.32,fy-z*1.55-6.);
    float so=26.+z*.62;
    float rf=sb(q.x,pc.x-ph.x,pc.x+ph.x,so)*sb(q.y,pc.y-ph.y,pc.y+ph.y,so*1.4);
    vec3 fl=vec3(.0105,.0090,.0078)*(.55+.9*gr.r);
    fl+=vec3(.40,.275,.165)*rf*lit*1.05*exp(-z/300.)*gloss;
    fl+=vec3(.26,.165,.085)*lit*.11*exp(-z/90.)*gloss;
    fl*=mix(.45,1.,seam);
    col=mix(col,fl,uRoom.y*smoothstep(-1.,2.,p.y-fy));
    col+=vec3(.42,.26,.12)*lit*uRoom.y*.20*exp(-abs(p.y-fy)/2.2)*sb(p.x,pc.x-ph.x*1.15,pc.x+ph.x*1.15,240.);
  }

  /* ── 빛기둥 ── */
  float beam=0.;
  if(uBeam.x>.001){
    vec2 q=p-vec2(uBeam.z,-560.); float an=atan(q.x,q.y); float w=uBeam.y;
    float cone=exp(-pow(an/w,2.)*2.4), core=exp(-pow(an/(w*.30),2.)*1.4);
    float r1=ns(vec2(an*2.7+.31,uT*.0075)).r, r2=ns(vec2(an*8.3-uT*.006,.71)).g;
    float rays=.38+1.25*r1*(.45+1.1*r2);
    float smk=.62+.85*ns(p*vec2(.00052,.00034)+vec2(uT*.0045,-uT*.0085)).r;
    float yy=p.y/1920.; float fall=mix(1.,.20,smoothstep(-.05,.95,yy));
    float tip=uBeam.w*1.18-.06; fall*=1.-smoothstep(tip-.22,tip,yy);
    beam=uBeam.x*(cone*.40+core*.34)*rays*smk*fall;
    col+=vec3(1.,.735,.455)*beam*.46;
  }

  /* ── 창틀(어두운 옻칠 나무) ── */
  float wood=uPaperB.z;
  if(wood>.001 && d>-1. && d<34.){
    float g=ns(vec2(p.x*.0009,p.y*.0042)+.2).b, g2=ns(vec2(p.y*.0009,p.x*.0042)).b;
    bool vert=abs(p.x-pc.x)>ph.x; float gn=vert?g2:g;
    float bev=smoothstep(0.,5.,d)*smoothstep(34.,28.,d);
    vec3 wc=vec3(.052,.032,.019)*(.55+.8*gn)*(.35+.65*bev);
    wc+=vec3(.62,.38,.18)*lit*(exp(-d/3.2)*.58+exp(-abs(d-31.)/1.6)*.05);
    if(p.y<pc.y-ph.y) wc+=vec3(1.,.66,.32)*exp(-pow((p.x-uBeam.z)/210.,2.))*uBeam.x*uBeam.w*(.20+.8*smoothstep(26.,33.,d))*.5;
    col=mix(col,wc,wood*smoothstep(-.5,.8,d)*smoothstep(34.,33.,d));
  }

  /* ── 족자 비단·축 ── */
  if(uRoll.y>.001){
    vec2 sh=ph+vec2(30.,74.); float ds=sdRB(p-pc,sh,2.);
    if(ds<2. && d>-1.){
      vec2 t=(p-pc)/22.; vec2 g=fract(t+vec2(.5*floor(t.y),0.))-.5; float pt=smoothstep(.30,.24,length(g))-smoothstep(.20,.14,length(g))*.8;
      vec3 sk=mix(vec3(.070,.082,.066),vec3(.120,.135,.100),n1.g)*(.65+.5*ns(p*.02).b)+vec3(.075,.062,.030)*pt;
      sk*=.42+lit*.95; sk+=vec3(.36,.27,.12)*exp(-abs(d-5.)/1.1)*.55*(.4+lit);
      col=mix(col,sk,uRoll.y*smoothstep(1.,-1.,ds)*smoothstep(-1.,.6,d));
    }
  }

  /* ── 한지 ── */
  vec2 fuv=(p+vec2(0.,uRoll.z))/820.; vec3 fb=texture(uFiber,fuv).rgb;
  float inP=smoothstep(.9,-.9,d);
  if(uRoll.z!=0.&&inP>.001){ vec2 pw=p+vec2(0.,uRoll.z); n1=ns(pw*.00061); n2=ns(pw*.0047); }
  if(inP>.001){
    vec2 q=(p-pc)/ph;
    float lan=exp(-(pow(q.x*.86,2.)+pow((q.y+.10)*.88,2.))*1.05);
    float L=glow*mix((.23+.72*lan)*(.82+.34*n1.r),.84+.10*lan+.10*(n1.r-.5),uMisc.y)*(.94+.12*n2.g);
    L*=mix(mix(.60,.80,uMisc.y),1.,smoothstep(0.,mix(52.,30.,uMisc.y),-d));
    L+=uBeam.x*uBeam.w*.34*glow*exp(-max(0.,p.y-(pc.y-ph.y))/230.)*exp(-pow((p.x-uBeam.z)/200.,2.));
    float D=0.;
    if(wood>.001){
      vec2 lu=(p-pc)/(ph*2.)+.5; vec4 lt=texture(uLattice,lu); L*=1.-wood*uMisc.x*(.34*lt.g+.20*lt.r);
    }
    if(uPaperB.w>.001){
      vec2 bu=(p-pc)/(ph*2.)+.5; vec2 sw=(ns(vec2(uT*.010,bu.y*.12)).rg-.5)*.030*(1.1-bu.y); sw+=(ns(vec2(uT*.031,bu.x*.3+.4)).rg-.5)*.006;
      vec4 br=texture(uBranch,bu+sw); float ctr=1.-.88*exp(-(q.x*q.x/.42+(q.y+.02)*(q.y+.02)/.24)); 
      // 매화 그림자는 사람의 얼굴 위로 지지 않는다
      float who=uInkP.x>.001?smoothstep(.1,.8,inkAt(p,4.).b)*uInkP.x*smoothstep(.1,.8,uFaceB.x):0.;
      L*=1.-uPaperB.w*ctr*(1.-.9*who)*(.50*br.r+.30*br.g);
    }
    // 먹
    if(uNB>0) D+=blooms(p,n1,n2,fb.b);
    float fI=0.,amb=0.,lat=0.;
    float rev=uFaceB.x;
    vec2 fq=(p-uFaceA.xy)/uFaceA.z; float un=1.-rev;
    // 온 얼굴이 옅은 담묵으로 먼저 앉고, 또렷함은 뒤따른다(이목구비만 뚫려 보이지 않게)
    float th=textureLod(uNoise,p*.0011+.13,3.5).r*.34+length((fq-vec2(0.,-.25))*vec2(.9,.72))*.13;
    float a=smoothstep(th-.12,th+.62,rev*1.12);
    if(uFaceA.w>.001||uFaceB.z>.001||(uFaceB.y>.001&&uInkP.w<.5)){
      vec2 wob=(ns(p*.0031).rg-.5)*un*26.+(n2.rg-.5)*un*10.;
      vec4 f=faceAt(p+wob,un*4.2+uFaceB.w);
      fI=f.r*uFaceA.w*a*(1.+.5*un); amb=f.g/.6*uFaceB.y; lat=f.a*uFaceB.z;
      fI*=.90+.24*(n2.g-.3);
    }
    if(uInkP.x>.001||(uInkP.w>.5&&uFaceB.y>.001)){
      vec4 k=inkAt(p+(ns(p*.0031).rg-.5)*un*un*22.,un*5.6+uFaceB.w);
      fI+=k.r*1.6*uInkP.x*a*(1.+.4*un)*(.88+.30*n2.g)*(1.-.25*fb.r); amb=stipple(p,k.g,1.)*uFaceB.y;
    }
    // 판독: 답과 몸과 얼굴에서 내려온 먹 실이 한 점에 모인다
    float bead=0.;
    if(uWeave.w>.001&&p.y>470.&&p.y<1000.){
      for(int i=0;i<3;i++){ float pr=uWeave[i]; if(pr<=0.) continue;
        float x0=i==0?250.:(i==1?540.:830.), yt=mix(505.,960.,pr), u=clamp((p.y-505.)/455.,0.,1.), s3=u*u*(3.-2.*u), dx=6.*u*(1.-u)*(540.-x0)/455.;
        float X=x0+(540.-x0)*s3+(ns(vec2(p.y*.0021,float(i)*.37+.1)).r-.5)*16.*(1.-u)*u*4.; float w=1.6+uWeaveW[i]*9.; w*=.72+.75*ns(vec2(p.y*.006,float(i)*.7)).g;
        float dl=abs(p.x-X)/sqrt(1.+dx*dx), on=smoothstep(yt+2.,yt-10.,p.y)*smoothstep(500.,512.,p.y);
        D+=(1.35*smoothstep(w,w*.35,dl+(fb.b-.12)*3.)+.16*exp(-dl/(w*2.6)))*on*uWeave.w;
        float bx=x0+(540.-x0)*pow(clamp((yt-505.)/455.,0.,1.),2.)*(3.-2.*clamp((yt-505.)/455.,0.,1.)); bead+=exp(-length(p-vec2(bx,yt))/7.)*step(pr,.999)*uWeave.w; } }
    // 스캔: 지난 자리는 한지 불이 꺼지고 빛 부조로 깨어난다
    float past=uScan.z*(1.-smoothstep(uScan.x-3.,uScan.x+3.,p.y));
    float dk=past;
    L*=1.-dk*.93; D+=fI*(1.-dk*.8);
    vec3 pcx=ramp(L);
    pcx*=1.+.13*fb.r-.19*fb.g-.10*(fb.b-.12);
    pcx*=exp(-D*vec3(2.75,2.84,2.92));
    pcx+=amberCol(amb*max(dk,1.-uScan.z))+vec3(.50,.66,.58)*lat*.42*max(dk,.35);
    pcx+=vec3(1.,.62,.22)*bead*1.5;
    if(uScan.y>.001){
      float sd=p.y-uScan.x; float ed=smoothstep(ph.x*1.02,ph.x*.80,abs(p.x-pc.x));
      pcx+=vec3(1.,.70,.34)*uScan.y*ed*(exp(-abs(sd)/2.0)*1.25+exp(-abs(sd)/16.)*.34+(sd<0.?exp(sd/130.)*.20:0.));
      if(uScan.w>-900.) pcx+=vec3(.95,.92,.84)*uScan.y*ed*exp(-abs(p.y-uScan.w)/1.6)*.8;
    }
    col=mix(col,pcx,inP);
  }

  /* ── 한지 등불(선택지·버튼) ── */
  for(int i=0;i<8;i++){
    vec4 l=uLamp[i]; float g=uLampG[i/4][i%4]; if(g<=.001||l.z<1.) continue;
    float a=sdRB(p-l.xy,l.zw,3.);
    if(a<120.){
      col+=vec3(.36,.235,.125)*exp(-max(a,0.)/26.)*max(0.,g-.25)*.34*step(0.,a);
      if(a<11.&&a>-1.){ float b=smoothstep(0.,2.,a)*smoothstep(11.,8.,a); vec3 wc=vec3(.036,.024,.016)*(.6+.8*ns(vec2(p.x*.001,p.y*.005)).b)*(.4+.6*b)+vec3(.60,.38,.19)*g*exp(-max(a,0.)/2.)*.45; col=mix(col,wc,smoothstep(11.,10.,a)*min(1.,g*3.)); }
      if(a<1.){
        vec2 q=(p-l.xy)/l.zw; float L=g*(.62+.34*exp(-(q.x*q.x*.9+q.y*q.y*.5)))*(.84+.32*n1.r)*(.93+.14*n2.g);
        L*=mix(.66,1.,smoothstep(0.,22.,-a));
        float D=uNB>0?blooms(p,n1,n2,fb.b):0.;
        vec3 c=ramp(L); c*=1.+.13*fb.r-.19*fb.g-.10*(fb.b-.12); c*=exp(-D*vec3(2.75,2.84,2.92));
        col=mix(col,c,smoothstep(.8,-.8,a)*min(1.,g*6.));
      }
    }
  }

  /* ── 족자 축 ── */
  if(uRoll.x>.001){
    for(int i=0;i<2;i++){
      float sg=i==0?-1.:1.; vec2 q=p-vec2(pc.x,pc.y+sg*(ph.y+(uRoll.y>.5?74.:0.)+13.));
      float hw=ph.x+(uRoll.y>.5?58.:36.); float rr=i==0?mix(9.,17.,uRoll.w):mix(19.,11.,uRoll.w); float wd=(asin(clamp(q.y/rr,-1.,1.))+uRoll.z/rr);
      float a=sdRB(q,vec2(hw,rr),3.);
      if(a<1.5){
        float h=q.y/rr; float b=sqrt(max(0.,1.-h*h)); float cap=smoothstep(hw-34.,hw-32.,abs(q.x));
        vec3 c=mix(vec3(.055,.020,.013)*(.4+b)+vec3(.85,.45,.22)*pow(max(0.,1.-abs(h+.42)*2.6),2.)*.30*(.3+lit),brass(q.x*.01+h+uRoll.z/rr,h),cap);
        // 축에 감긴 종이의 결이 함께 돈다
        c*=1.-(1.-cap)*.38*smoothstep(.45,.75,ns(vec2(p.x*.002,wd*.16)).g);
        col=mix(col,c,uRoll.x*smoothstep(1.,-1.,a));
      }
      col*=1.-uRoll.x*.45*exp(-max(0.,a)/12.)*step(0.,a)*step(0.,sg*q.y);
    }
  }

  /* ── 렌즈 링·유리 ── */
  if(uRing.x>.001 && dot(p-pc,p-pc)<(uRing.y+240.)*(uRing.y+240.)){
    vec2 q=p-pc; float r=length(q), R=uRing.y, a=atan(q.y,q.x); float x=r-R;
    if(x<0.){
      // 유리: 가장자리 어둠, 초승달 반사
      float e=smoothstep(R*.70,R,r); col*=1.-uRing.w*e*e*.52;
      float hl=exp(-pow((r-R*.925)/(R*.012),2.))*pow(max(0.,cos(a+2.25)),22.);
      hl+=.45*exp(-pow((r-R*.945)/(R*.006),2.))*pow(max(0.,cos(a-.75)),30.);
      col+=vec3(.95,.90,.80)*hl*.62*uRing.w;
    }
    vec3 rc=vec3(0.); float rm=0.;
    float W1=13., W2=30.;
    if(x>-1.&&x<W1){ float h=(x/W1)*2.-1.; rc=brass(a,h); rm=smoothstep(-1.,.5,x)*smoothstep(W1,W1-1.,x); }
    else if(x>=W1&&x<W1+W2){ // 흑칠 눈금판 + 청자 상감
      float h=(x-W1)/W2; rc=vec3(.016,.017,.017)*(1.+.6*cos(a*2.+.8)); rm=1.;
      float u=(a+1.5707963)/6.2831853; u=fract(u); float i=u*120.; float f=abs(fract(i+.5)-.5)/120.*6.2831853*r; float mj=1.-step(.5,mod(floor(i+.5),10.));
      float tl=mix(.40,.74,mj); float tk=smoothstep(1.25+mj*.55,.35,f)*step(.14,h)*step(h,.14+tl);
      float on=step(u,uRing.z+.0001); rc=mix(rc,mix(vec3(.24,.33,.30),vec3(1.12,.74,.32),on),tk*mix(.55,1.,on));
      rc+=vec3(1.,.6,.25)*on*.05*exp(-pow((u-uRing.z)*28.,2.))*step(.001,uRing.z)*(1.-step(.999,uRing.z))*14.*tk;
    }
    else if(x>=W1+W2&&x<W1+W2+11.){ float h=((x-W1-W2)/11.)*2.-1.; rc=brass(a+.6,h); rm=smoothstep(W1+W2+11.,W1+W2+10.,x); }
    col=mix(col,rc,rm*uRing.x);
    if(x>W1+W2+10.) col*=1.-uRing.x*.5*exp(-(x-W1-W2-11.)/26.);
  }

  /* ── 8엽 조리개 ── */
  if(uAp.y>.001 && dot(p-pc,p-pc)<(uRing.y+2.)*(uRing.y+2.)){
    vec2 q=p-pc; float r=length(q), R=uRing.y;
    float op=uAp.x*R*1.16; float rot=uAp.z+(1.-uAp.x)*.9;
    float ds=-1e9; float id=0.; vec2 bn=vec2(0.);
    for(int i=0;i<8;i++){ float a=float(i)*.7853982+rot; vec2 n=vec2(cos(a),sin(a)); float v=dot(q,n)-op; if(v>ds){ ds=v; id=float(i); bn=n; } }
    float cov=smoothstep(-1.,1.,ds)*smoothstep(R+1.,R-1.,r);
    if(cov>.001){
      float tn=dot(q,vec2(-bn.y,bn.x)); float sweep=ds/R;
      vec3 bc=vec3(.072,.070,.070)*(.42+.95*(.5+.5*cos(id*2.4+tn*.0035+rot*3.)));
      bc+=vec3(.26,.23,.19)*pow(max(0.,cos(tn*.0050+id*.7+.6)),12.)*.55; bc+=vec3(.55,.40,.24)*exp(-abs(tn+R*.42)/1.4)*.22; // 솔질 금속 광택
      bc+=(ns(vec2(tn*.012,ds*.0011+id*.2)).b-.5)*.012;
      bc+=vec3(.95,.62,.30)*exp(-ds/2.2)*(.12+.88*uAp.x)*.55*step(0.,ds);
      bc*=1.-.45*smoothstep(R*.65,R,r);
      col=mix(col,bc,cov*uAp.y);
    }
  }

  /* ── 확대경 ── */
  if(uMag.w>.001 && dot(p-uMag.xy,p-uMag.xy)<(uMag.z+200.)*(uMag.z+200.)){
    vec2 q=p-uMag.xy; float r=length(q), R=uMag.z, x=r-R, a=atan(q.y,q.x);
    if(x<0.){
      float k=r/R; float z=mix(uMagB.x,uMagB.x*.80,pow(k,4.)); vec2 s=uMag.xy+q/z;
      vec4 f=faceAt(s,uMagB.z*2.4);
      if(uInkP.w>.5){ vec4 i=inkAt(s,uMagB.z*2.4); float t=pow(i.g,1.35)*1.12; f.g=(t*.42+stipple(s,t,2.3)*.62)*.6; f.g*=1.-min(1.,i.r*1.6)*.55; }
      vec3 g=mix(vec3(.030,.021,.013),vec3(.008,.007,.006),k)+texture(uFiber,s/820.).r*vec3(.045,.028,.012);
      g+=amberCol(f.g/.6*uMagB.y)*1.05+vec3(.50,.68,.60)*f.a*.20;
      g*=1.-pow(k,5.)*.72;
      g+=vec3(.95,.90,.80)*(exp(-pow((r-R*.90)/(R*.016),2.))*pow(max(0.,cos(a+2.2)),18.)*.6);
      col=mix(col,g,uMag.w);
    } else {
      float W=20.; if(x<W){ float h=(x/W)*2.-1.; vec3 c=x<8.?brass(a,(x/8.)*2.-1.):(x>15.?brass(a+.8,((x-15.)/5.)*2.-1.):vec3(.02)); col=mix(col,c,uMag.w*smoothstep(W,W-1.,x)); }
      else col*=1.-uMag.w*.55*exp(-(x-W)/24.);
    }
  }

  /* ── 바닥 빛웅덩이 · 점광 ── */
  if(uRoom.z>.001){
    vec2 q=(p-vec2(uBeam.z,1600.))/vec2(470.,58.); float r=dot(q,q);
    float g=exp(-r*1.7)*.44+exp(-r*.35)*.12; g*=.8+.4*ns(p*vec2(.0011,.006)).g;
    col+=vec3(1.,.70,.40)*g*uRoom.z;
    col+=vec3(1.,.80,.48)*exp(-abs(p.y-1600.)/1.2)*exp(-pow((p.x-uBeam.z)/330.,2.))*uRoom.z*.42;
  }
  if(uSpark.w>.0005){
    vec2 q=p-uSpark.xy; float r=length(q);
    col+=vec3(1.,.86,.62)*uSpark.w*(exp(-r/uSpark.z)*1.6+exp(-r/(uSpark.z*7.))*.22);
    col+=vec3(1.,.72,.40)*uSpark.w*exp(-abs(q.y)/1.5)*exp(-abs(q.x)/(uSpark.z*26.))*.8;
  }
  col+=vec3(1.,.80,.55)*beam*.13*inP;

  /* ── 진주 초상의 몸: 뒤의 빛을 가리고 살결을 옅게 받친다 ── */
  if(uMisc.z>.001){
    vec2 q=(p-uFaceA.xy)/uFaceA.z; float de=min(length(q-vec2(-.46,-.42)),length(q-vec2(.46,-.42))); float up=smoothstep(.0,.22,uMisc.w-.62*clamp(smoothstep(0.,2.6,de)+(ns(q*.21).r-.5)*.16,0.,1.)-.20);
    if(up>.001&&abs(q.x)<2.5&&abs(q.y)<3.){ vec4 k=inkAt(p,2.); float v=smoothstep(.2,.9,k.b)*up*uMisc.z; col=mix(col,col*.05+vec3(.0065,.006,.0058),v*.94)+vec3(.22,.180,.138)*pow(k.g,1.5)*v*mix(.3,.95,smoothstep(1.5,-1.7,q.y)); }
  }

  /* ── 손끝 파문 ── */
  for(int i=0;i<4;i++){ vec4 r=uRip[i]; if(r.w<=0.) continue;
    float D=length(p-r.xy); float R=r.z*340.; float w=exp(-pow((D-R)/(5.+22.*r.z),2.))*.8+exp(-pow((D-R*.62)/(4.+14.*r.z),2.))*.4;
    float k=r.w*(1.-r.z)*(1.-r.z); vec3 lc=mix(vec3(1.,.80,.52),vec3(-.55,-.50,-.42),inP*sat(glow*1.4)); col+=lc*w*k*.55;
  }

  /* ── 먹이 화면을 삼킨다 ── */
  if(uSwal.x>.001){
    vec4 m1=ns(p*.00092+.4), m2=ns(p*.0034);
    float l0=length((p-uSwal.yz)/vec2(1.,1.12))/1500.; float gw=smoothstep(0.,.3,l0)*.75+.25;
    float D=l0+((m1.r-.5)*.34+(m2.g-.5)*.10+(m2.b-.5)*.05)*gw; float e=uSwal.x*1.42-.10; float c=1.-smoothstep(e-.085,e,D); float rim=exp(-pow((D-e+.05)/.035,2.))*c;
    col=mix(col,vec3(.0085,.0086,.009)+vec3(.010,.009,.008)*m2.g,sat(c*1.02)); col*=1.-rim*.25;
  }
  o=vec4(max(col,0.),1.);
}`

/** 진주 흉상 입자 */
export const VS_PEARL = `#version 300 es
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec4 aM; // 난수, 어둠, 종류, 페이드
uniform vec4 uView2; // 논리→클립: 2/w,2/h,ox,oy
uniform vec4 uB;     // x,y,크기,포인트배율
uniform vec4 uC;     // yaw,pitch,모임,세기
uniform vec4 uD;     // 림, 초점z, 심도, 가림패스
uniform vec3 uTint; uniform float uT; uniform float uBeamX;
uniform sampler2D uNoise;
out vec4 vC; out float vSoft;
float h1(float x){ return fract(sin(x*127.1)*43758.5453); }
void main(){
  vec3 p=aP,n=aN; float s=aM.x, r1=h1(s+.13), r2=h1(s+.71), r3=h1(s+.37);
  p.z+=.72; float c=cos(uC.x),q=sin(uC.x); p.xz=vec2(c*p.x+q*p.z,-q*p.x+c*p.z); n.xz=vec2(c*n.x+q*n.z,-q*n.x+c*n.z);
  c=cos(uC.y);q=sin(uC.y); float py=p.y-1.6; p.yz=vec2(c*py-q*p.z+1.6,q*py+c*p.z); n.yz=vec2(c*n.y-q*n.z,q*n.y+c*n.z); p.z-=.72;
  float k=1./(1.-p.z*.055);
  vec2 sc=uB.xy+p.xy*uB.z*k;
  // 빛: 천장 주광 + 앞 보조광
  float key=max(0.,dot(n,normalize(vec3(-.30,-.80,.62)))), fil=max(0.,dot(n,normalize(vec3(.35,-.05,.93))));
  float t=.03+.92*pow(key,1.12)+.13*fil; t*=1.-aM.y*.93;
  float body=aM.z; t=mix(t,t*1.12+.07*max(0.,n.z),body);
  float rim=pow(clamp(1.-n.z,0.,1.),2.4)*smoothstep(-.35,.1,n.z)*(.5+.5*smoothstep(-.2,.7,abs(n.x)));
  float fall=mix(1.12,.30,smoothstep(-1.4,4.2,aP.y)); float a=pow(clamp(t,0.,1.),mix(1.75,2.05,body))*mix(1.12,.92*fall,body);
  vec3 col=mix(vec3(.955,.930,.885),r1<.16?vec3(.93,.80,.60):(r1>.9?vec3(.84,.90,.95):vec3(.955,.930,.885)),.8);
  col=mix(col,uTint*1.35+.12,clamp(rim*1.5*uD.x,0.,1.));
  a+=rim*(.10+.62*uD.x)*mix(1.,.7,body);
  a*=smoothstep(-.12,.12,n.z)*aM.w;
  float tw=.82+.34*sin(uT*(1.2+r2*2.6)+r3*40.); a*=mix(1.,tw,.55);
  // 바닥 가루에서 떠올라 모인다. 눈이 먼저 이쪽을 보고, 얼굴과 머리와 어깨가 뒤따른다
  float g=uC.z; float fly=0.;
  if(g<1.){
    vec2 qe=(sc-uB.xy)/uB.z; float de=min(length(qe-vec2(-.42,-.36)),length(qe-vec2(.42,-.36)));
    float od=clamp(smoothstep(0.,2.6,de)+(texture(uNoise,qe*.21).r-.5)*.16,0.,1.);
    float d=clamp((g-.62*od-.12*r1)/.26,0.,1.);
    float an=r2*6.2832, rd=pow(r3,.72)*(1.+.35*r1*r1); vec2 st=vec2(uBeamX+cos(an)*rd*420.,1600.+sin(an)*rd*34.);
    float e=d*d*(3.-2.*d); fly=sin(d*3.14159);
    vec2 sw=(texture(uNoise,vec2(s*7.,uT*.03+s)).rg-.5)*vec2(300.,120.)*fly;
    sc=mix(st,sc,e)+sw; a=mix((.05+.30*r1*step(.62,r2))*(1.-.75*rd),a,smoothstep(.55,1.,d)); a+=fly*.34*step(.4,r1); if(d<=0.) a*=.55+.45*sin(uT*2.+s*60.);
  }
  float dz=abs(p.z-uD.y); float blur=clamp(dz*uD.z,0.,1.);
  float sz=(1.25+1.25*r2+2.2*blur*r1)*uB.w*mix(1.,.86,body);
  a*=mix(1.,.62,blur);
  vSoft=blur;
  // 가림막(뒤가 비치지 않게)은 점 셋에 하나만, 대신 진하게
  if(uD.w>.5){
    float full=step(.9,aM.w); // 사라져 가는 아래쪽은 잘게, 나머지는 크게
    gl_PointSize=mix(20.,mix(12.,25.,body),full)*uB.w; vC=vec4(0.,0.,0.,mix(.30*aM.w,mix(.62,.80,body)*step(fract(s*61.7),.36),full)*step(-.1,n.z)*smoothstep(.7,1.,g));
    sc-=n.xy/max(.25,length(n.xy))*mix(6.,14.5,body)*smoothstep(.80,.15,n.z); // 윤곽 밖으로 비어져 나오지 않게 안으로 당긴다
  }
  else { gl_PointSize=sz*(1.+fly*.5); vC=vec4(col*mix(vec3(1.),vec3(1.12,.98,.80),key*.7),min(1.9,a*2.05)*uC.w); }
  gl_Position=vec4(sc.x*uView2.x+uView2.z,-(sc.y*uView2.y+uView2.w),0.,1.);
  if(vC.a<.003){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=1.; }
}`
export const FS_POINT = `#version 300 es
precision highp float; in vec4 vC; in float vSoft; out vec4 o;
void main(){ vec2 q=gl_PointCoord*2.-1.; float r=dot(q,q); if(r>1.) discard; float a=mix(1.-r*r,1.-r,vSoft)*vC.a; o=vec4(vC.rgb*a,a); }`

/** 진주 초상: 방문자의 먹 초상을 그대로 진주 가루로 옮긴다. 점의 자리는 꼭짓점 번호에서 바로 나온다(고르게 흩어지는 R2 수열) */
export const VS_MOTE = `#version 300 es
uniform sampler2D uInk,uNoise;
uniform vec4 uView2,uB,uC,uRoi; // 논리→클립 / x,y,크기,포인트배율 / yaw,pitch,모임,세기 / 초상 영역
uniform vec2 uD; // 림, 심도
uniform vec3 uTint; uniform float uT,uBeamX;
out vec4 vC; out float vSoft;
float h1(float x){ return fract(sin(x*127.1)*43758.5453); }
void main(){
  uvec2 h=uint(gl_VertexID+1)*uvec2(3242174889u,2447445414u); vec2 uv=vec2(h>>8u)/16777216.;
  float s=fract(float(gl_VertexID%9973)*.61803+uv.x*7.), r1=h1(s+.13), r2=h1(s+.71+uv.y), r3=h1(s+.37+uv.x);
  uv+=(vec2(r2,r3)-.5)*.0032;
  vec4 k=textureLod(uInk,uv,.6); float m=k.b, far=textureLod(uInk,uv,5.).b, near=textureLod(uInk,uv,3.).b;
  vC=vec4(0.); vSoft=0.; gl_PointSize=1.; gl_Position=vec4(2.,2.,2.,1.);
  if(m<.03) return;
  vec2 q=uRoi.xy+uv*uRoi.zw;
  // 고개를 돌리면 코가 볼보다 더 움직인다(먹 초상과 같은 2.5D)
  float e=max(0.,1.-(q.x*q.x/1.25+(q.y+.05)*(q.y+.05)/2.3)), z=sqrt(e)*.34+.10*exp(-(q.x*q.x/.035+(q.y-.12)*(q.y-.12)/.07))-.07;
  vec2 sc=uB.xy+(q+vec2(uC.x,uC.y)*z)*uB.z;
  // 살은 빛 부조로, 머리와 옷은 붓결로 읽는다
  float t=k.g, dark=smoothstep(.18,.62,k.r), strand=pow(k.a,2.2);
  float top=smoothstep(1.5,-1.7,q.y); // 빛은 위에서 떨어진다
  float a=.022+1.42*pow(t,1.32)*mix(.40,1.16,top)+dark*(.02+.42*strand*strand)*(.18+.82*top*top);
  float edge=1.-smoothstep(.42,.93,mix(near,far,.45)); float rim=edge*smoothstep(.25,.7,m)*smoothstep(2.3,.6,q.y);
  a+=rim*(.10+.78*uD.x)*mix(.55,1.,top);
  vec3 col=mix(vec3(.955,.930,.885),r1<.16?vec3(.95,.80,.58):(r1>.9?vec3(.84,.90,.95):vec3(.955,.930,.885)),.8);
  col=mix(col,uTint*1.5+.14,clamp(rim*1.35*uD.x,0.,1.));
  a*=mix(1.,.80+.36*sin(uT*(1.2+r2*2.6)+r3*40.),.5);
  // 가장자리는 가루가 되어 흩어진다
  float loose=(1.-smoothstep(.15,.95,m)); sc+=(texture(uNoise,uv*3.+vec2(uT*.012,-uT*.009)).rg-.5)*vec2(150.,210.)*loose*(.4+r1); a*=mix(1.,.55,loose);
  // 어깨 끝에서는 가루가 바닥으로 흘러내린다
  float drip=step(.80,r2)*smoothstep(.95,.35,m)*smoothstep(.6,1.4,q.y), fall=fract(uT*(.045+.05*r1)+r3); sc+=vec2((r1-.5)*60.,(1590.-sc.y)*fall*fall)*drip; a=mix(a,(.30+.5*r1)*(1.-fall)*smoothstep(.0,.12,fall),drip);
  // 바닥 가루에서 떠올라 모인다. 눈이 먼저 이쪽을 보고, 얼굴과 머리와 어깨가 뒤따른다
  float g=uC.z, fly=0.;
  if(g<1.){
    float de=min(length(q-vec2(-.46,-.42)),length(q-vec2(.46,-.42))), od=clamp(smoothstep(0.,2.6,de)+(texture(uNoise,q*.21).r-.5)*.16,0.,1.), d=clamp((g-.62*od-.12*r1)/.26,0.,1.);
    float an=r2*6.2832, rd=pow(r3,.72)*(1.+.35*r1*r1); vec2 st=vec2(uBeamX+cos(an)*rd*420.,1600.+sin(an)*rd*34.);
    float w=d*d*(3.-2.*d); fly=sin(d*3.14159);
    vec2 sw=(texture(uNoise,vec2(s*7.,uT*.03+s)).rg-.5)*vec2(320.,130.)*fly;
    sc=mix(st,sc,w)+sw; a=mix((.05+.30*r1*step(.62,r2))*(1.-.75*rd),a,smoothstep(.55,1.,d)); a*=1.-.45*fly; a+=fly*.26*step(.55,r1); if(d<=0.) a*=.55+.45*sin(uT*2.+s*60.);
  }
  float blur=clamp((1.-e)*uD.y*.55,0.,1.)*step(.62,r3); vSoft=blur;
  gl_PointSize=(1.05+1.55*sqrt(clamp(a,0.,1.))+.9*r2*r2+2.2*blur*r1)*uB.w*(1.+fly*.5);
  vC=vec4(col*mix(vec3(1.),vec3(1.12,.98,.80),.45*smoothstep(.3,.9,t)),min(1.7,a*1.75*mix(1.,.62,blur))*uC.w);
  gl_Position=vec4(sc.x*uView2.x+uView2.z,-(sc.y*uView2.y+uView2.w),0.,1.);
  if(vC.a<.004){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=1.; }
}`

/** 먼지·보케 */
export const VS_DUST = `#version 300 es
layout(location=0) in vec4 aS;
uniform vec4 uView2; uniform vec4 uBeam; uniform vec4 uP; // 포인트배율, 세기, 보케, 창빛
uniform vec4 uPaper; uniform float uT;
out vec4 vC; out float vK;
void main(){
  float bk=step(aS.w,-.5); float s=abs(aS.w);
  vec2 p; float sz,a; vec3 c;
  if(bk<.5){
    float sp=5.+s*15.; float y=mod(aS.y*2100.-uT*sp*(aS.z>.5?-1.:1.),2100.)-90.;
    float x=aS.x*1500.-210.+sin(uT*.21+s*40.)*24.+sin(uT*.07+s*90.)*46.;
    p=vec2(x,y); vec2 q=p-vec2(uBeam.z,-560.); float an=atan(q.x,q.y); float in1=exp(-pow(an/uBeam.y,2.)*2.2)*uBeam.x*uBeam.w;
    vec2 dd=max(abs(p-uPaper.xy)-uPaper.zw,0.); float in2=exp(-length(dd)/170.)*uP.w*.55;
    float dep=aS.z; sz=(1.+dep*dep*3.4); a=(in1*1.15+in2)*(.10+.75*s*s)/(1.+dep*1.4); a*=.7+.5*sin(uT*.9+s*70.); c=vec3(1.,.80,.52);
  } else {
    p=vec2(aS.x*1240.-80.+sin(uT*.05+aS.z*20.)*60.,aS.y*1900.+cos(uT*.043+aS.z*31.)*50.); sz=50.+aS.z*150.; a=uP.z*(.006+.020*s); a*=.7+.3*sin(uT*.23+aS.z*50.);
    c=aS.z<.5?vec3(1.,.74,.42):(aS.z<.8?vec3(1.,.84,.60):vec3(.96,.90,.80));
  }
  vC=vec4(c,a*uP.y); vK=bk; gl_PointSize=max(1.,sz*uP.x);
  gl_Position=vec4(p.x*uView2.x+uView2.z,-(p.y*uView2.y+uView2.w),0.,1.);
  if(vC.a<.0012){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=1.; }
}`
export const FS_DUST = `#version 300 es
precision highp float; in vec4 vC; in float vK; out vec4 o;
void main(){ vec2 q=gl_PointCoord*2.-1.; float r=length(q); if(r>1.) discard;
  float a=vK>.5?(smoothstep(1.,.35,r)*(.8+.2*smoothstep(.3,.7,r))):pow(1.-r,1.6); o=vec4(vC.rgb*a*vC.a,0.); }`

export const FS_DOWN = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform vec2 uPx;
void main(){ vec3 a=texture(uTex,vUv).rgb*4.; a+=texture(uTex,vUv+uPx*vec2(-1,-1)).rgb+texture(uTex,vUv+uPx*vec2(1,-1)).rgb+texture(uTex,vUv+uPx*vec2(-1,1)).rgb+texture(uTex,vUv+uPx).rgb; o=vec4(min(a/8.,vec3(8.)),1.); }`
export const FS_UP = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uTex,uAdd; uniform vec2 uPx; uniform float uK;
void main(){ vec3 a=vec3(0.); a+=texture(uTex,vUv+uPx*vec2(-1,0)).rgb+texture(uTex,vUv+uPx*vec2(1,0)).rgb+texture(uTex,vUv+uPx*vec2(0,-1)).rgb+texture(uTex,vUv+uPx*vec2(0,1)).rgb;
  a=a*2.+texture(uTex,vUv+uPx*vec2(-1,-1)*.7).rgb+texture(uTex,vUv+uPx*vec2(1,-1)*.7).rgb+texture(uTex,vUv+uPx*vec2(-1,1)*.7).rgb+texture(uTex,vUv+uPx*.7).rgb; o=vec4(texture(uAdd,vUv).rgb+a/12.*uK,1.); }`
export const FS_FINAL = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o;
uniform sampler2D uTex,uBloom,uD1,uD2,uNoise; uniform vec4 uF; // 노출, 블룸, 초점흐림, 비네트
uniform vec4 uG; // 그레인, 시간, 종횡, 암전
uniform vec2 uRes;
void main(){
  vec2 q=vUv-.5; 
  vec3 c; float ca=.0011*dot(q,q)*4.;
  c.r=texture(uTex,vUv+q*ca).r; c.g=texture(uTex,vUv).g; c.b=texture(uTex,vUv-q*ca).b;
  if(uF.z>.002){ vec3 b1=texture(uD1,vUv).rgb,b2=texture(uD2,vUv).rgb; c=mix(c,mix(b1,b2,smoothstep(.35,1.,uF.z)),smoothstep(0.,.35,uF.z)); }
  vec3 b=texture(uBloom,vUv).rgb; 
  c+=b*uF.y; c+=max(b-.62,0.)*uF.y*.9;
  c*=uF.x;
  float v=smoothstep(.30,.86,length(q*vec2(uG.z,1.))); c*=1.-v*uF.w;
  // 필름 어깨
  float mx=max(c.r,max(c.g,c.b)); float tm=mx<.72?mx:.72+.28*(1.-exp(-(mx-.72)*2.7)); c*=tm/max(mx,1e-4); c=mix(c,vec3(tm)*vec3(1.,.972,.905),smoothstep(1.0,2.4,mx)*.7);
  float g=texture(uNoise,vUv*uRes/512.+fract(vec2(uG.y*7.13,uG.y*3.71))).a-.5; float l=dot(c,vec3(.3,.6,.1));
  c+=g*uG.x*(.35+.65*sqrt(clamp(l,0.,1.)))*(1.-.45*l);
  c*=1.-uG.w; o=vec4(c+(g*.004),1.);
}`
