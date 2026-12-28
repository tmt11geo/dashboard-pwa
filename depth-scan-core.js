import {prior} from './vio-sync.mjs';
import {log,mul,transpose,exp,scale} from './vio-math.mjs';
import {trackMatches} from './depth-scan-flow.js?v=11';
// Experimental RGB/relative-depth registration. Arbitrary units; no metric SLAM.
// Rigid orientation: Horn (1987), doi:10.1364/JOSAA.4.000629.
export const MAX_POINTS=32000, MAX_VIEWS=40;
const I=[1,0,0,0,1,0,0,0,1], dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const sub=(a,b)=>a.map((v,i)=>v-b[i]), norm=a=>Math.hypot(...a);
const median=a=>{const s=[...a].sort((x,y)=>x-y);return s[Math.floor(s.length/2)];};
export const rotate=(r,p)=>[dot(r.slice(0,3),p),dot(r.slice(3,6),p),dot(r.slice(6,9),p)];
export const transform=(t,p)=>rotate(t.r,p).map((v,i)=>v*t.s+t.t[i]);
export function compose(a,b){const r=[];for(let i=0;i<3;i++)for(let j=0;j<3;j++)r.push(a.r[i*3]*b.r[j]+a.r[i*3+1]*b.r[j+3]+a.r[i*3+2]*b.r[j+6]);return {r,s:a.s*b.s,t:transform(a,b.t)};}
export function fitSimilarity(a,b,rotationOnly=false){
 if(a.length<3||a.length!==b.length)return null;
 const center=x=>[0,1,2].map(k=>x.reduce((s,p)=>s+p[k],0)/x.length),ca=rotationOnly?[0,0,0]:center(a),cb=rotationOnly?[0,0,0]:center(b);
 const aa=a.map(p=>sub(p,ca)),bb=b.map(p=>sub(p,cb)),h=Array(9).fill(0);
 for(let n=0;n<a.length;n++)for(let i=0;i<3;i++)for(let j=0;j<3;j++)h[i*3+j]+=aa[n][i]*bb[n][j];
 const [xx,xy,xz,yx,yy,yz,zx,zy,zz]=h;
 const m=[[xx+yy+zz,yz-zy,zx-xz,xy-yx],[yz-zy,xx-yy-zz,xy+yx,zx+xz],[zx-xz,xy+yx,-xx+yy-zz,yz+zy],[xy-yx,zx+xz,yz+zy,-xx-yy+zz]];
 // Jacobi symmetric eigen-decomposition, including 180-degree rotations.
 const v=[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
 for(let n=0;n<40;n++){
  let p=0,q=1;for(let i=0;i<4;i++)for(let j=i+1;j<4;j++)if(Math.abs(m[i][j])>Math.abs(m[p][q])){p=i;q=j;}
  if(Math.abs(m[p][q])<1e-12)break;
  const angle=.5*Math.atan2(2*m[p][q],m[q][q]-m[p][p]),c=Math.cos(angle),s=Math.sin(angle);
  const pp=m[p][p],qq=m[q][q],pq=m[p][q];
  for(let k=0;k<4;k++)if(k!==p&&k!==q){const kp=m[k][p],kq=m[k][q];m[k][p]=m[p][k]=c*kp-s*kq;m[k][q]=m[q][k]=s*kp+c*kq;}
  m[p][p]=c*c*pp-2*s*c*pq+s*s*qq;m[q][q]=s*s*pp+2*s*c*pq+c*c*qq;m[p][q]=m[q][p]=0;
  for(let k=0;k<4;k++){const kp=v[k][p],kq=v[k][q];v[k][p]=c*kp-s*kq;v[k][q]=s*kp+c*kq;}
 }
 let largest=0;for(let i=1;i<4;i++)if(m[i][i]>m[largest][largest])largest=i;
 const [w,x,y,z]=v.map(row=>row[largest]);
 const r=[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)];
 const den=aa.reduce((s,p)=>s+dot(p,p),0);if(den<1e-10)return null;
 const scale=rotationOnly?1:aa.reduce((s,p,i)=>s+dot(rotate(r,p),bb[i]),0)/den;
 if(!Number.isFinite(scale)||scale<=0)return null;
 return {r,s:scale,t:cb.map((v,i)=>v-scale*rotate(r,ca)[i])};
}
export function validateFrame(f){
 if(!f||!Number.isInteger(f.width)||!Number.isInteger(f.height)||f.width<32||f.height<32||f.width>224||f.height>224)throw Error('Invalid scan frame dimensions');
 if(f.raw.length!==f.width*f.height||f.pixels.length!==f.width*f.height*4)throw Error('Invalid scan buffers');
 if(f.K&&(!Array.isArray(f.K)||f.K.length!==9||!f.K.every(Number.isFinite)||f.K[0]<=0||f.K[4]<=0||f.K[2]<0||f.K[2]>=f.width||f.K[5]<0||f.K[5]>=f.height||f.K[8]!==1))throw Error('Invalid scan calibration');
 if(!Array.from(f.raw).every(Number.isFinite))throw Error('Nonfinite scan depth');
}
export function features(f){
 if(f.tracking){if(f.tracking.length!==640*480*4)throw Error('Invalid tracking image');return features({width:640,height:480,pixels:f.tracking,descriptorRadius:16,descriptorStep:4,cellSize:80,cellLimit:4,minScore:.008}).map(p=>({...p,x:(p.x+.5)*f.width/640-.5,y:(p.y+.5)*f.height/480-.5}));}
 const {width:w,height:h,pixels}=f,g=new Float32Array(w*h);
 for(let i=0;i<g.length;i++)g[i]=(pixels[4*i]*.299+pixels[4*i+1]*.587+pixels[4*i+2]*.114)/255;
 const candidates=[],radius=f.descriptorRadius||4,step=f.descriptorStep||2,margin=Math.max(6,radius+2);
 for(let y=margin;y<h-margin;y+=2)for(let x=margin;x<w-margin;x+=2){
  let xx=0,yy=0,xy=0;for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){const i=(y+dy)*w+x+dx,gx=g[i+1]-g[i-1],gy=g[i+w]-g[i-w];xx+=gx*gx;yy+=gy*gy;xy+=gx*gy;}
  const score=(xx+yy-Math.hypot(xx-yy,2*xy))/2;if(score>(f.minScore||.025))candidates.push({x,y,score});
 }
 candidates.sort((a,b)=>b.score-a.score);const out=[],cells=new Map();
 for(const p of candidates){
  const key=Math.floor(p.x/(f.cellSize||28))+','+Math.floor(p.y/(f.cellSize||28));if((cells.get(key)||0)>=(f.cellLimit||6)||out.some(q=>Math.hypot(p.x-q.x,p.y-q.y)<6))continue;
  const d=[];for(let y=-radius;y<=radius;y+=step)for(let x=-radius;x<=radius;x+=step)d.push(g[(p.y+y)*w+p.x+x]);
  const mean=d.reduce((a,b)=>a+b)/d.length,sd=Math.sqrt(d.reduce((s,v)=>s+(v-mean)**2,0)/d.length);
  if(sd<.03)continue;p.d=d.map(v=>(v-mean)/sd);out.push(p);cells.set(key,(cells.get(key)||0)+1);if(out.length===240)break;
 }
 return out;
}
export function matchFeatures(a,b){
 const distance=(p,q)=>p.d.reduce((s,v,i)=>s+(v-q.d[i])**2,0)/p.d.length;
 const nearest=(from,to)=>from.map(p=>{let best=Infinity,second=Infinity,index=-1;for(let i=0;i<to.length;i++){const q=to[i];if(Math.hypot(p.x-q.x,p.y-q.y)>32)continue;const d=distance(p,q);if(d<best){second=best;best=d;index=i;}else if(d<second)second=d;}return best<.65&&best<second*.65?index:-1;});
 const ab=nearest(a,b),ba=nearest(b,a);return ab.flatMap((j,i)=>j>=0&&ba[j]===i?[{a:a[i],b:b[j]}]:[]);
}
function range(raw){let lo=Infinity,hi=-Infinity;for(const v of raw){lo=Math.min(lo,v);hi=Math.max(hi,v);}if(hi-lo<1e-6)throw Error('Depth has no variation');const scale=median(Array.from(raw).filter(v=>v>0));if(!(scale>0))throw Error('Depth has no positive values');return {lo,span:hi-lo,scale};}
export function cameraIntrinsics(f){const focal=Math.max(f.width,f.height)/(2*Math.tan(55*Math.PI/360));return f.K||[focal,0,(f.width-1)/2,0,focal,(f.height-1)/2,0,0,1];}
export function point(f,p,shift=0){
 const x=Math.max(0,Math.min(f.width-1,p.x)),y=Math.max(0,Math.min(f.height-1,p.y)),ix=Math.floor(x),iy=Math.floor(y),jx=Math.min(ix+1,f.width-1),jy=Math.min(iy+1,f.height-1),dx=x-ix,dy=y-iy;
 const value=(f.raw[iy*f.width+ix]*(1-dx)+f.raw[iy*f.width+jx]*dx)*(1-dy)+(f.raw[jy*f.width+ix]*(1-dx)+f.raw[jy*f.width+jx]*dx)*dy;
 const q=value/f.range.scale+shift;
 if(q<.08)return null;const z=1/q;
 const k=cameraIntrinsics(f);return [(p.x-k[2])*z/k[0],-(p.y-k[5])*z/k[4],z];
}
function coverage(matches,w,h){const cells=new Set(matches.map(m=>Math.min(2,Math.floor(m.b.x/w*3))+','+Math.min(2,Math.floor(m.b.y/h*3))));const xs=matches.map(m=>m.b.x),ys=matches.map(m=>m.b.y);return cells.size>=4&&Math.max(...xs)-Math.min(...xs)>w*.35&&Math.max(...ys)-Math.min(...ys)>h*.35;}
export function poseDiagnostics(pose,depth){
 const r=pose.r,angle=Math.acos(Math.max(-1,Math.min(1,(r[0]+r[4]+r[8]-1)/2)));
 const factor=angle<1e-8?0:angle/(2*Math.sin(angle))*180/Math.PI;
 return {rotationDegrees:angle*180/Math.PI,rotationVectorDegrees:angle>Math.PI-1e-5?null:[r[7]-r[5],r[2]-r[6],r[3]-r[1]].map(v=>v*factor),translation:pose.t.slice(),translationOverDepth:norm(pose.t)/depth,depthScale:pose.s};
}
// Independent calibrated rotation competitor, robust to mismatched RGB features.
export function rotationCompetition(matches,current,reference){
 const ck=cameraIntrinsics(current),rk=cameraIntrinsics(reference),ray=(p,k)=>{const v=[(p.x-k[2])/k[0],-(p.y-k[5])/k[4],1],n=norm(v);return v.map(x=>x/n);};
 const a=matches.map(m=>ray(m.b,ck)),b=matches.map(m=>ray(m.a,rk));let seed=719,best=null;
 const random=n=>{seed=(1664525*seed+1013904223)>>>0;return seed%n;};
 for(let trial=0;trial<96;trial++){
  const ids=new Set();while(ids.size<3)ids.add(random(matches.length));const indices=[...ids],fit=fitSimilarity(indices.map(i=>a[i]),indices.map(i=>b[i]),true);if(!fit)continue;
  const errors=a.map((v,i)=>{const p=rotate(fit.r,v);return p[2]>0?Math.hypot(p[0]*rk[0]/p[2]+rk[2]-matches[i].a.x,-p[1]*rk[4]/p[2]+rk[5]-matches[i].a.y):Infinity;});
  const count=errors.filter(e=>e<.7).length,med=median(errors);if(!best||count>best.count||(count===best.count&&med<best.error))best={count,error:med,ratio:count/matches.length};
 }return best;
}
export function register(reference,current,matcher=trackMatches,fixedShift=null){
 const result=estimatePose(reference,current,matcher,fixedShift);
 if(!result.ok&&prior(reference.imu,current.imu)){
  const fallback=estimatePose({...reference,imu:null},current,matcher,fixedShift);
  fallback.diagnostics.imuRejected=true;
  return fallback;
 }
 return result;
}
function estimatePose(reference,current,matcher,fixedShift){
 const diagnostics={stage:'features',displacementPx:null,rotationOnlyErrorPx:null,rotationDegrees:null,rotationVectorDegrees:null,translationOverDepth:null,translation:null,depthScale:null,inverseDepthShift:null,inlierRatio:null,normalizedError:null,reprojectionPx:null,coverage:null,referenceFeatures:reference.features.length,currentFeatures:current.features.length,matches:0};
 const reject=(code,reason,extra={})=>({ok:false,code,reason,diagnostics:{...diagnostics},...extra});
 const imu=prior(reference.imu,current.imu);
 const gyroSigma=current.imu?.source==='capture' ? .012 : .03;
 const matches=(reference.tracking&&current.tracking?matcher(reference,current,imu):matchFeatures(reference.features,current.features)).filter(m=>point(reference,m.a,reference.shift));
 diagnostics.matches=matches.length;diagnostics.coverage=matches.length>0&&coverage(matches,current.width,current.height);
 if(matches.length<16||!diagnostics.coverage)return reject('shared-detail','Not enough shared detail. Return towards the last accepted view.',{matches:matches.length});
 const displacement=median(matches.map(m=>Math.hypot(m.a.x-m.b.x,m.a.y-m.b.y)));
 diagnostics.displacementPx=displacement;
 if(current.K&&current.tracking){const competition=rotationCompetition(matches,current,reference);diagnostics.rotationSupport=competition?.ratio??0;diagnostics.robustRotationErrorPx=competition?.error??null;}
 if(displacement<2.5)return reject('duplicate','Image change is too small to align another view.',{matches:matches.length});
 const ck=cameraIntrinsics(current),rk=cameraIntrinsics(reference),focalR=Math.sqrt(ck[0]*ck[4]);
 const ray=(p,k)=>{const v=[(p.x-k[2])/k[0],-(p.y-k[5])/k[4],1];const n=norm(v);return v.map(x=>x/n);};
 const raysA=matches.map(m=>ray(m.b,ck)),raysB=matches.map(m=>ray(m.a,rk));
 const rotation=fitSimilarity(raysA,raysB,true);
 if(!rotation)return reject('rotation-fit','Motion estimate is degenerate. Try more shared detail.',{matches:matches.length});
 const rotationError=median(raysA.map((p,i)=>norm(sub(rotate(rotation.r,p),raysB[i]))*focalR));
 diagnostics.rotationOnlyErrorPx=rotationError;diagnostics.stage='rotation-prefilter';
 if(!current.K&&rotationError<1.5)return reject('rotation-prefilter','Image motion is rotation-like or ambiguous; 3D translation has not been evaluated.',{matches:matches.length});
 diagnostics.stage='depth-fit';
 const target=matches.map(m=>point(reference,m.a,reference.shift));
 const depth=median(target.filter(Boolean).map(p=>p[2])),threshold=depth*.035;
 let seed=2197,best=null;
 const random=n=>{seed=(1664525*seed+1013904223)>>>0;return seed%n;};
 const shifts=fixedShift!==null?[fixedShift]:[-.8,-.6,-.4,-.2,-.1,0,.1,.2,.4,.6,1,0];
 for(let si=0;si<shifts.length;si++){
  if(si===11&&best){for(const d of [-.075,-.05,-.025,.025,.05,.075])shifts.push(best.shift+d);}
  const shift=shifts[si];
  const source=matches.map(m=>point(current,m.b,shift));const valid=source.flatMap((p,i)=>p?[i]:[]);if(valid.length<16)continue;
  for(let trial=0;trial<100;trial++){
   const ids=new Set();while(ids.size<4)ids.add(valid[random(valid.length)]);const sample=[...ids];
   const pose=fitSimilarity(sample.map(i=>source[i]),sample.map(i=>target[i]));if(!pose||pose.s<.2||pose.s>4)continue;
   const inliers=[];let error=0;
   for(let i=0;i<matches.length;i++){if(!source[i])continue;const e=norm(sub(transform(pose,source[i]),target[i]));if(e<threshold){inliers.push(i);error+=e;}}
   if(inliers.length<16)continue;
   // Bounded inertial loss cannot override low visual support or geometry gates.
   const deviation=imu?norm(log(mul(transpose(imu),pose.r))):0;
   const variance=gyroSigma**2;
   const score=inliers.length-error/threshold*.2-Math.min(3,.5*deviation**2/variance);
   if(!best||score>best.score)best={score,shift,source,inliers,pose};
  }
 }
 diagnostics.inlierRatio=(best?.inliers.length||0)/matches.length;
 if(best){Object.assign(diagnostics,poseDiagnostics(best.pose,depth),{inverseDepthShift:best.shift,normalizedError:median(best.inliers.map(i=>norm(sub(transform(best.pose,best.source[i]),target[i]))/depth))});}
 if(!best||best.inliers.length/matches.length<.6)return reject('depth-consensus','Depth alignment uncertain. Return towards the last accepted view.',{matches:matches.length,inliers:best?.inliers.length||0});
 let pose=fitSimilarity(best.inliers.map(i=>best.source[i]),best.inliers.map(i=>target[i]));
 if(imu){
  const residual=norm(log(mul(transpose(imu),pose.r)));
  diagnostics.imuRotationErrorRad=residual;
  if(residual>.12){
   // A bad prior or sensor alignment must not force a bad visual pose.
   return reject('prior-disagreement','Inertial prior disagrees with image motion');
  }
 }
 // Local line search between the depth optimum and the gyro orientation.
 // Refit scale and translation at each angle using the same visual inliers.
 if(imu&&diagnostics.imuRotationErrorRad<.06){
  const indices=best.inliers;
  const center=points=>[0,1,2].map(k=>indices.reduce((s,i)=>s+points[i][k],0)/indices.length);
  const a=center(best.source),b=center(target);
  const direction=log(mul(transpose(pose.r),imu));
  const energy=p=>{
   let cost=0;
   for(const i of indices){
    const x=transform(p,best.source[i]),m=matches[i].a;
    if(x[2]<=0)return Infinity;
    const px=Math.hypot(x[0]*rk[0]/x[2]+rk[2]-m.x,rk[5]-x[1]*rk[4]/x[2]-m.y);
    cost+=(norm(sub(x,target[i]))/(depth*.022))**2+(px/1.8)**2;
   }
   return cost/indices.length+.08*(norm(log(mul(transpose(p.r),imu)))/gyroSigma)**2;
  };
  const initial=pose;
  let min=energy(initial);
  for(const fraction of [.05,.15,.3,.5]){
   const r=mul(initial.r,exp(scale(direction,fraction)));
   let top=0,bottom=0;
   for(const i of indices){
    const x=sub(best.source[i],a);
    top+=dot(rotate(r,x),sub(target[i],b));bottom+=dot(x,x);
   }
   if(bottom<1e-10)continue;
   const s=top/bottom,candidate={r,s,t:sub(b,scale(rotate(r,a),s))};
   const cost=energy(candidate);
   if(cost<min){pose=candidate;min=cost;diagnostics.imuFraction=fraction;}
  }
 }
 const accepted=best.inliers.map(i=>matches[i]);
 const angle=Math.acos(Math.max(-1,Math.min(1,(pose.r[0]+pose.r[4]+pose.r[8]-1)/2)));
 const translation=norm(pose.t)/depth;
 const errors=best.inliers.map(i=>norm(sub(transform(pose,best.source[i]),target[i]))/depth);
 const reprojection=best.inliers.map(i=>{const p=transform(pose,best.source[i]),m=matches[i].a;return Math.hypot(p[0]*rk[0]/p[2]+rk[2]-m.x,-p[1]*rk[4]/p[2]+rk[5]-m.y);});
 Object.assign(diagnostics,poseDiagnostics(pose,depth),{stage:'geometry',inverseDepthShift:best.shift,normalizedError:median(errors),reprojectionPx:median(reprojection),coverage:coverage(accepted,current.width,current.height)});
 const detail={matches:matches.length,inliers:best.inliers.length};
 if(!diagnostics.coverage||median(errors)>.022||median(reprojection)>1.8||angle>.22||translation>.18||pose.s<.3||pose.s>3)return reject('geometry-limits','Depth alignment is inconsistent; return toward the last accepted view.',detail);
 if(current.K&&((diagnostics.rotationSupport>.9&&diagnostics.robustRotationErrorPx<.5)||(diagnostics.rotationSupport>.6&&diagnostics.robustRotationErrorPx<Math.min(.5,median(reprojection)*.5))))return reject('rotation-ambiguous','Rotation alone explains this view. Take a small sideways step while keeping overlap.',detail);
 if(translation<.008)return reject('translation-small','Estimated translation is too small; sideways motion could not be resolved.',detail);
 diagnostics.stage='accepted';
 return {ok:true,pose,shift:best.shift,...detail,error:median(errors),reprojection:median(reprojection),diagnostics};

}
export class ScanMap{
 constructor(){this.clear();}
 clear(){this.voxels=new Map();this.reference=null;this.views=0;this.orientation=null;}
 add(f){
  validateFrame(f);if(this.views>=MAX_VIEWS||this.voxels.size>=MAX_POINTS)return {ok:false,full:true,reason:'Scan limit reached. Finish and save this scene.'};
  if(this.reference&&JSON.stringify(f.K||null)!==JSON.stringify(this.reference.K||null))return {ok:false,reason:'Calibration changed. Start a new scan.'};
  if(this.reference&&(f.width!==this.reference.width||f.height!==this.reference.height||f.orientation!==this.orientation))return {ok:false,reason:'Keep the phone in its original orientation, or finish and start a new scan.'};
  f.range=range(f.raw);f.features=features(f);
  if(f.features.length<24)return {ok:false,reason:'Aim at a stationary surface with more detail.'};
  const result=this.reference?register(this.reference,f):{ok:true,pose:{r:I,s:1,t:[0,0,0]},shift:0,matches:0,inliers:0};
  if(!result.ok)return result;
  f.shift=result.shift;f.pose=this.reference?compose(this.reference.pose,result.pose):result.pose;
  if(f.pose.s<.15||f.pose.s>6)return {...result,ok:false,code:'scale-drift',reason:'Scale drift is too large. Finish this scene and start a new scan.'};
  // Preserve existing surfaces. New observations only fill unoccupied voxels;
  // conflicting colours/depth do not move previously accepted geometry.
  const additions=[];const keys=new Set();
  for(let y=2;y<f.height-2;y+=3)for(let x=2;x<f.width-2;x+=3){
   const p=point(f,{x,y},f.shift);if(!p)continue;const q=transform(f.pose,p);if(q.some(v=>!Number.isFinite(v)||Math.abs(v)>100))continue;
   const key=q.map(v=>Math.floor(v/.035)).join(',');if(this.voxels.has(key)||keys.has(key))continue;
   const i=(y*f.width+x)*4;additions.push([key,[...q,...f.pixels.slice(i,i+3)]]);keys.add(key);
  }
  if(this.reference&&additions.length<20)return {...result,ok:false,code:'covered',reason:'This area is already covered. Move a little further sideways.'};
  if(this.voxels.size+additions.length>MAX_POINTS)return {ok:false,full:true,reason:'Scene memory limit reached. Finish and save.'};
  for(const [key,p] of additions)this.voxels.set(key,p);
  this.reference=f;this.orientation=f.orientation;this.views++;
  return {...result,views:this.views,points:this.voxels.size,added:additions.length};
 }
 snapshot(){return {format:'tactical-relief',version:1,units:'arbitrary',views:this.views,points:[...this.voxels.values()]};}
}
export function validateScene(s){
 if(!s||s.format!=='tactical-relief'||s.version!==1||s.units!=='arbitrary'||!Number.isInteger(s.views)||s.views<1||s.views>MAX_VIEWS||!Array.isArray(s.points)||!s.points.length||s.points.length>MAX_POINTS)throw Error('Unsupported or oversized relief file');
 for(const p of s.points)if(!Array.isArray(p)||p.length!==6||!p.every(Number.isFinite)||p.slice(0,3).some(v=>Math.abs(v)>100)||p.slice(3).some(v=>!Number.isInteger(v)||v<0||v>255))throw Error('Invalid relief point');
 return {format:'tactical-relief',version:1,units:'arbitrary',views:s.views,points:s.points.map(p=>p.slice())};
}
// Motion is a capture-stability heuristic, never a pose/registration estimate.
export class CaptureGate{
 constructor(){this.reset();}
 reset(){this.previous=null;this.anchor=null;this.retryImage=null;this.stillSince=null;this.nextAt=0;}
 complete(now,image,accepted){this.previous=null;this.stillSince=null;this.nextAt=now+1800;if(accepted){this.anchor=image?.slice()||null;this.retryImage=null;}else this.retryImage=image?.slice()||null;}
 sample(image,now){
  const difference=(a,b)=>a.reduce((s,v,i)=>s+Math.abs(v-b[i]),0)/a.length;
  const motion=this.previous?difference(image,this.previous):Infinity;this.previous=image.slice();
  const novelty=this.anchor?difference(image,this.anchor):Infinity;
  if(motion>.025)this.stillSince=null;else if(this.stillSince===null)this.stillSince=now;
  const stable=this.stillSince!==null&&now-this.stillSince>=800;
  const retryBlocked=this.retryImage&&difference(image,this.retryImage)<=.035;
  return {motion,novelty,capture:stable&&now>=this.nextAt&&novelty>.035&&!retryBlocked,state:motion>.08?'slow':retryBlocked?'retry':!stable?'hold':novelty<=.035?'move':'ready'};
 }
}
