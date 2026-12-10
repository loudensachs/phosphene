import type { OpDef, ParamDef } from '../types';

const f = (name:string, def:number, min=0, max=1):ParamDef =>
  ({k:'float', name, def, min, max, step:0.001});
const pair = [{name:'a', type:'tex' as const}, {name:'b', type:'tex' as const}];
const progress = f('progress',0.5);

export const ops: OpDef[] = [{
  type:'popupStack', label:'Popup Stack', category:'Composite', output:'tex',
  inputs:[pair[0], {...pair[1], optional:true}],
  help:'Stack desktop windows over A. Connect B for alternating pictures. Animate count to open windows, then expand to fill the screen with the newest one. Set scatter to zero for a centred title card.',
  params:[{k:'int',name:'count',def:7,min:0,max:32},f('size',0.36,0.1,1),
    f('scatter',0.85),f('border',0.009,0,0.05),f('titleBar',0.026,0,0.08),
    f('crop',0.45),f('expand',0),f('seed',1,0,999)],
  body:`
fn op(uv:vec2f)->vec4f {
  let ar=vec2f(g.aspect,1.);
  for(var i=u.count-1;i>=0;i--){
    let n=f32(i)+u.seed*43.;
    let h=hash22(vec2f(n,17.));
    let e=select(0.,u.expand,i==u.count-1);
    let s=mix(u.size*(0.8+0.4*hash11(n)),1.,e);
    let p=(uv-0.5-(h-0.5)*(1.-s)*u.scatter*(1.-e))*ar;
    let halfSize=ar*s*0.5;
    let d=abs(p)-halfSize;
    let rim=u.border*(1.-e);
    let t=u.titleBar*(1.-e);
    if(d.x>rim || p.y>halfSize.y+rim || p.y < -halfSize.y-rim-t){continue;}
    if(p.y < -halfSize.y-rim){
      let x=(halfSize.x-p.x)/t;
      let y=(p.y+halfSize.y+rim)/t+0.5;
      let buttons=x>0. && x<3. && abs(fract(x)-0.5)<0.32;
      let caption=x>3. && p.x+halfSize.x<t*5. && fract(x*4.)<0.65;
      return vec4f(vec3f(select(0.82,0.12,abs(y)<0.23 && (buttons||caption))),1.);
    }
    if(max(d.x,d.y)>0.){return vec4f(1.);}
    let z=u.crop*(1.-e);
    let q=0.5+(p/(ar*s)+(h-0.5)*z)/(1.+z);
    if(u.has_b>0.5 && i%2==0){return textureSampleLevel(b,smp,q,0.);}
    return textureSampleLevel(a,smp,q,0.);
  }
  return textureSampleLevel(a,smp,uv,0.);
}`,
},{
  type:'mosaicCut',label:'Mosaic Cut',category:'Composite',output:'tex',inputs:pair,
  help:'Animate progress from A to B. Blocks swap shots at staggered times and resolve into sharp detail. Flash briefly reverses the colours at the cut.',
  params:[progress,f('cells',26,4,160),f('stagger',0.85),f('punch',0.35,0,2),f('flash',0),f('seed',1,0,999)],
  body:`
fn op(uv:vec2f)->vec4f {
  let t=u.progress;
  if(t<=0.){return textureSampleLevel(a,smp,uv,0.);}
  if(t>=1.){return textureSampleLevel(b,smp,uv,0.);}
  let k=1.-abs(2.*t-1.);
  let grid=u.cells*vec2f(g.aspect,1.);
  let id=floor(uv*grid);
  let scale=exp2(floor(log2(1./k)));
  let q=(floor(uv*grid*scale)+0.5)/(grid*scale);
  let cut=mix(0.5,hash21(id+u.seed),u.stagger);
  var c=textureSampleLevel(a,smp,0.5+(q-0.5)/(1.+u.punch*k),0.);
  if(t>=cut){c=textureSampleLevel(b,smp,0.5+(q-0.5)/(1.+u.punch*k),0.);}
  return vec4f(mix(c.rgb,1.-c.rgb,u.flash*smoothstep(0.76,1.,k)),c.a);
}`,
},{
  type:'tearMerge',label:'Torn Merge',category:'Composite',output:'tex',inputs:pair,
  help:'Animate Progress to rip from a frame edge. Side chooses where the tear starts. Roughness shapes its path, Drag pulls the footage around it and Feather softens the seam. Burn applies to the strip and highlight modes.',
  params:[progress,{k:'enum',name:'mode',options:['Horizontal strips','Vertical strips','Highlights','Edge tear'],def:3},
    {k:'enum',name:'side',options:['Left','Right','Top','Bottom'],def:0},
    f('strips',34,2,250),f('roughness',0.62),f('drag',0.13,-1,1),f('feather',0.018),f('burn',0.35),f('seed',1,0,999)],
  body:`
fn tear_coords(uv:vec2f)->vec2f {
  if(u.side==1){return vec2f(1.-uv.x,uv.y);}
  if(u.side==2){return uv.yx;}
  if(u.side==3){return vec2f(1.-uv.y,uv.x);}
  return uv;
}

fn edge_tear(uv:vec2f,t:f32)->vec4f {
  let p=tear_coords(uv);
  let seed=u.seed*19.7;
  let y=p.y;
  // Keep the path tied to the material. Only the broad shape shifts as it pulls apart.
  let run=0.65*t+0.35*smoothstep(0.,1.,t);
  let buckle=vnoise(vec2f(y*3.6,seed+t*0.9))-0.5;
  let ridges=snoise(vec3f(y*13.,seed,0.4));
  let chips=snoise(vec3f(y*49.,seed,1.8));
  let grain=snoise(vec3f(y*181.,seed,4.5));
  let tongue=pow(sat(0.5+0.65*ridges),3.);
  let rip=u.roughness*(0.44*buckle+0.12*ridges+0.035*chips+0.009*grain+0.28*tongue);
  let startPoint=0.28+hash11(seed)*0.28;
  let spread=pow(abs(y-startPoint),0.78)*0.44*(1.-smoothstep(0.,0.65,t));
  let front=mix(-0.10,1.11,run)+sin(t*3.141593)*rip-spread;
  let d=front-p.x;
  let crossPixels=select(g.res.x,g.res.y,u.side>=2);
  let aa=max(0.8/crossPixels,u.feather*0.04);
  let cover=smoothstep(-aa,aa,d);

  // A patch of footage stretches back from the tear and releases as it opens.
  let strain=sin(t*3.141593)*abs(u.drag);
  let retreat=exp(-abs(d)/(0.033+strain*0.32));
  let tension=0.38+0.62*vnoise(vec2f(y*9.,seed+1.));
  let drift=vec2f(u.drag*sin(t*3.141593)*retreat*tension,-strain*retreat*buckle*0.57);
  let direction=select(1.,-1.,u.side==1 || u.side==3);
  let delta=vec2f(drift.x*direction,drift.y);
  let pull=select(delta,delta.yx,u.side>=2);
  let before=textureSampleLevel(a,smp,uv-pull,0.);
  let after=textureSampleLevel(b,smp,uv+pull*0.42,0.);
  return mix(before,after,cover);
}
fn op(uv:vec2f)->vec4f {
  let t=u.progress;
  if(t<=0.){return textureSampleLevel(a,smp,uv,0.);}
  if(t>=1.){return textureSampleLevel(b,smp,uv,0.);}
  if(u.mode==3){return edge_tear(uv,t);}
  let base=textureSampleLevel(a,smp,uv,0.);
  let p=select(uv,uv.yx,u.mode==1);
  let r=hash11(floor(p.y*u.strips)+u.seed*31.);
  let key=select(p.x,1.-sat(luma(base.rgb)),u.mode==2);
  let w=0.001+u.feather*0.5;
  let d=mix(-w-0.06,1.+w+0.06,t)-mix(key,r,u.roughness);
  let edge=1.-smoothstep(0.,w+0.05,abs(d));
  let off=select(vec2f(1.,0.),vec2f(0.,1.),u.mode==1)*edge*u.drag*(r+0.5);
  let c=mix(textureSampleLevel(a,smp,uv-off,0.),textureSampleLevel(b,smp,uv+off,0.),smoothstep(-w,w,d));
  return vec4f(c.rgb+vec3f(1.,0.48,0.19)*edge*edge*u.burn,c.a);
}`,
},{
  type:'whipCut',label:'Whip Cut',category:'Composite',output:'tex',inputs:pair,
  help:'Keyframe progress linearly over 6–12 frames. The camera accelerates into the cut and recoils on landing. Shutter skews the exposure across rows. Bend warps the lens and fringe separates colours along the motion.',
  params:[progress,f('angle',-17,-180,180),f('travel',0.34,-1,1),f('zoom',0.45,0,3),
    f('roll',23,-180,180),f('blur',0.24),f('overlap',0.015),
    f('shutter',0.72),f('bend',0.44),f('shake',0.62),f('fringe',0.44),
    f('exposure',0.38,-1,2),f('grit',0.32),f('seed',1,0,999)],
  body:`
fn op(uv:vec2f)->vec4f {
  let t=u.progress;
  if(t<=0.){return textureSampleLevel(a,smp,uv,0.);}
  if(t>=1.){return textureSampleLevel(b,smp,uv,0.);}
  // Integrate the camera path over the shutter interval. Rows expose at
  // different times, so the cut travels through the image during the swing.
  let ar=vec2f(g.aspect,1.);
  let axis=rot(radians(u.angle))*vec2f(1.,0.);
  let crossAxis=vec2f(-axis.y,axis.x);
  let p=(uv-0.5)*ar;
  let envelope=4.*t*(1.-t);
  let scan=dot(p,crossAxis)+0.19*dot(p,axis);
  let jitter=hash21(floor(uv*g.res));
  let line=vnoise(vec2f(scan*53.,u.seed));
  let local=t+envelope*u.shutter*(scan*0.22+(line-0.5)*0.028);
  let noise=hash11(u.seed+1.)*6.28;
  var sum=vec4f(0.);
  var weights=vec4f(0.);
  for(var i=0;i<32;i++){
    let s=(f32(i)+jitter)/32.-0.5;
    let time=sat(local+s*u.blur*0.38*envelope);
    let incoming=time>=0.5;
    let phase=select(time*2.,(1.-time)*2.,incoming);
    let speed=pow(phase,select(3.8,2.45,incoming));
    let recoil=select(-0.035,0.12,incoming)*sin(phase*6.28)*phase;
    let drive=select(1.,-1.,incoming)*(speed+recoil);
    let shake=u.shake*phase*phase;
    let swing=radians(u.roll)*(drive+shake*0.36*sin(time*19.+noise));
    let q=rot(swing)*p;
    let lens=1.+u.zoom*(speed+0.26*phase)+0.12*abs(drive);
    let kick=vec2f(sin(time*37.+noise),cos(time*27.+noise))*shake*0.065;
    let bend=u.bend*drive*(dot(p,p)*0.32+scan*0.34);
    let pos=(q+axis*(drive*u.travel+bend)+crossAxis*0.09*drive+kick)/lens;
    let uv2=0.5+pos/ar;
    // Fall off outside the lens instead of reflecting duplicate faces.
    let edge=max(abs(uv2.x-0.5),abs(uv2.y-0.5));
    let vignette=1.-smoothstep(0.50,0.60,edge);
    let w=max(0.00001,u.overlap*0.35);
    let m=smoothstep(0.5-w,0.5+w,time);
    var c=vec4f(0.);
    if(m<1.){c+=textureSampleLevel(a,smp,uv2,0.)*(1.-m);}
    if(m>0.){c+=textureSampleLevel(b,smp,uv2,0.)*m;}
    let weight=vec4f(1.+s*u.fringe*1.9,1.,1.-s*u.fringe*1.9,1.)*(1.-abs(s)*0.65);
    sum+=vec4f(c.rgb*vignette,c.a)*weight;
    weights+=weight;
  }
  let c=sum/weights;
  let hit=exp(-abs(local-0.5)*20.);
  return vec4f(c.rgb*(1.+hit*u.exposure)+hit*(jitter-0.5)*u.grit*0.15,c.a);
}`,
}];
