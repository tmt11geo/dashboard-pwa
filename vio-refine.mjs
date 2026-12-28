import {add,sub,scale,dot,norm,mv,zero,transpose,log} from './vio-math.mjs'
import {integrate} from './vio-sync.mjs?v=4'

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v))
const median=a=>a.sort((x,y)=>x-y)[Math.floor(a.length/2)]
// Wider gyro-guided search on difficult frames. Reject low contrast,
// ambiguous minima and inconsistent reverse matches. Refine subpixel offsets.
function patch(a,b,x,y,X,Y,radius){
 const i=160*y+x
 let best=Infinity,second=Infinity,bx=0,by=0
 function cost(u,v){
  const j=v*160+u
  let sum=0
  for(let k=-2;k<=2;k++)for(let h=-2;h<=2;h++){
   const off=160*k+h
   sum+=Math.abs(a[i+off]-b[j+off])
  }
  return sum
 }
 for(let v=Math.max(3,Y-radius);v<=Math.min(116,Y+radius);v++)
  for(let u=Math.max(3,X-radius);u<=Math.min(156,X+radius);u++){
   const c=cost(u,v)
   if(c<best){second=best;best=c;bx=u;by=v}
   else if(c<second)second=c
  }
 if(best>=800||best>=.94*second)return null
 const refine=(l,r)=>clamp(.5*(l-r)/Math.max(1,l+r-2*best),-.5,.5)
 return [bx+refine(cost(bx-1,by),cost(bx+1,by)),by+refine(cost(bx,by-1),cost(bx,by+1))]
}
export function recoverTracks(a,b,K,R){
 const inv=transpose(R),points=[]
 for(let y=9;y<114;y+=11)for(let x=9;x<154;x+=11){
  const u=(x-K[2])/K[0],v=(y-K[5])/K[4],p=mv(inv,[u,v,1])
  if(p[2]<.3)continue
  const X=Math.round(K[2]+K[0]*p[0]/p[2]),Y=Math.round(K[5]+K[4]*p[1]/p[2])
  const q=patch(a,b,x,y,X,Y,9)
  if(!q)continue
  const back=patch(b,a,Math.round(q[0]),Math.round(q[1]),x,y,3)
  if(!back||Math.hypot(back[0]-x,back[1]-y)>1.35)continue
  points.push({u,v,dx:(q[0]-x)/K[0],dy:(q[1]-y)/K[4]})
 }
 return points
}
// Estimate timing from signed angular changes in sufficiently excited
// windows. Require a clear, interior minimum. Update future frames only.
export class LagEstimator {
 constructor(base){this.base=base;this.rows=[];this.updates=0}
 push(buffer,M,from,to,points,offset){
  if(points.length<15)return offset
  const v=[median(points.map(p=>p.dy/(1+p.v*p.v))),median(points.map(p=>-p.dx/(1+p.u*p.u)))]
  this.rows.push({from,to,v})
  this.rows=this.rows.filter(p=>p.to>to-4000)
  if(this.rows.length<14||to-(this.check??0)<600)return offset
  this.check=to
  const candidates=[]
  for(let lag=-64;lag<=48;lag+=8){
   const series=[]
   for(const p of this.rows.slice(0,-1)){
    const r=integrate(buffer.interval(p.from+this.base+lag,p.to+this.base+lag,M))
    if(r)series.push([p.v,log(r).slice(0,2)])
   }
   if(series.length<.8*this.rows.length)continue
   const energy=series.reduce((s,[,w])=>s+dot(w,w),0)
   if(energy<.015)continue
   const loss=series.reduce((s,[u,w])=>s+Math.min(.0025,dot(sub(u,w),sub(u,w))),0)/energy
   candidates.push({lag,loss})
  }
  const best=candidates.sort((a,b)=>a.loss-b.loss)[0]
  if(candidates.length<12||best.loss>.35||best.lag===-64||best.lag===48)return offset
  const far=candidates.find(c=>Math.abs(c.lag-best.lag)>=24)
  if(!far||far.loss<best.loss*1.08)return offset
  this.updates++
  return offset+clamp(this.base+best.lag-offset,-4,4)
 }
}
// A bounded smoother between observed stops. Subtract the accumulated velocity
// error linearly in time. No position, shape, endpoint or distance constraint.
export function smoothLeg(rows){
 if(rows.length<10||rows.length>150||rows.filter(r=>!r.dv).length>.12*rows.length)return null
 rows=rows.map(r=>r.dv?r:{...r,dv:zero()})
 const T=rows.reduce((s,r)=>s+r.dt,0)
 const bias=scale(rows.reduce((s,r)=>add(s,r.dv),zero()),1/T)
 if(norm(bias)>.65)return null
 let v=zero(),turn=0
 const samples=rows.map(r=>{
  const dv=sub(r.dv,scale(bias,r.dt))
  const mid=add(v,scale(dv,.5));v=add(v,dv);turn+=r.turn
  return {mid,flow:r.flow,dt:r.dt}
 })
 // Estimate effective depth by robust scalar least squares on low-pass
 // velocities. Suppress turns, weak excitation and inconsistent directions.
 if(turn>1&&norm(samples.reduce((s,r)=>add(s,scale(r.mid,r.dt)),zero()))<.45)
  return {pivot:true,samples}
 if(turn>1.5)return null
 const windows=[]
 for(let i=2;i<samples.length-2;i++){
  const block=samples.slice(i-2,i+3).filter(p=>p.flow)
  if(block.length<3)continue
  const mean=k=>scale(block.reduce((s,p)=>add(s,p[k]),zero()),1/block.length)
  const a=mean('mid'),f=mean('flow')
  if(norm(a)>.12&&norm(f)>.04)windows.push({a,f})
 }
 if(windows.length<7)return null
 const sum=fn=>windows.reduce((s,r)=>s+fn(r),0)
 const xy=sum(({a,f})=>dot(a,f)),xx=sum(({f})=>dot(f,f)),yy=sum(({a})=>dot(a,a))
 const correlation=xy/Math.sqrt(xx*yy)
 if(correlation<.75)return null
 let depth=xy/xx
 for(let i=0;i<3;i++){
  const w=({a,f})=>1/Math.max(.09,norm(sub(a,scale(f,depth))))
  depth=sum(r=>w(r)*dot(r.a,r.f))/sum(r=>w(r)*dot(r.f,r.f))
 }
 if(depth<.3||depth>12)return null
 return {depth,correlation,samples}
}
export class StopSmoother {
 constructor(){this.rows=[];this.anchored=false;this.fits=0}
 push(tracker,row,still){
  const F=tracker.filter
  if(row.dt>.2||this.rows.length>150){this.rows=[];this.anchored=false}
  if(!still){
   if(this.anchored)this.rows.push(row)
   return
  }
  const fitted=this.anchored&&smoothLeg(this.rows)
  if(fitted?.pivot){
   let pos=this.rows[0].start
   fitted.samples.forEach(({mid,dt},i)=>{
    pos=add(pos,scale(mid,dt));this.rows[i].point.fused=pos
   })
   F.p=pos
  }else if(fitted){
   const {depth,correlation,samples}=fitted
   const ratio=depth/tracker.depth
   if(ratio>.4&&ratio<2.5){
    this.fits++
    const weight=clamp((correlation-.7)*2,0,.5)
    tracker.depth*=1+weight*(ratio-1)
    let pos=this.rows[0].start
    for(let i=0;i<samples.length;i++){
     const {mid,flow,dt}=samples[i]
     const vel=flow?add(scale(mid,.45),scale(flow,.55*tracker.depth)):mid
     pos=add(pos,scale(vel,dt))
     this.rows[i].point.fused=pos
    }
    F.p=pos
   }
  }
  this.anchored=true;this.rows=[]
 }
}

// A near-repeat of an earlier view supplies a weak displacement measurement.
// Estimate translation and expansion from spatially distributed inliers.
// Never assume the recording ends at its start or that its path is a square.
export function matchView(points,K){
 if(points.length<28)return null
 let inliers=[]
 for(let i=0;i<points.length;i+=3)for(let j=i+1;j<points.length;j+=5){
  const a=points[i],b=points[j],x=a.u-b.u,y=a.v-b.v
  const length=x*x+y*y
  if(length<.1)continue
  const z=((a.dx-b.dx)*x+(a.dy-b.dy)*y)/length
  if(Math.abs(z)>.12)continue
  const matches=points.filter(p=>Math.hypot((p.dx-a.dx-z*(p.u-a.u))*K[0],(p.dy-a.dy-z*(p.v-a.v))*K[4])<2.5)
  if(matches.length>inliers.length)inliers=matches
 }
 if(inliers.length<Math.max(24,.56*points.length))return null
 const quadrants=new Set(inliers.map(p=>Number(p.u>0)+2*Number(p.v>0)))
 if(quadrants.size<4)return null
 const mean=k=>inliers.reduce((s,p)=>s+p[k],0)/inliers.length
 const u=mean('u'),v=mean('v'),x=mean('dx'),y=mean('dy')
 const denom=inliers.reduce((s,p)=>s+(p.u-u)**2+(p.v-v)**2,0)
 if(denom/inliers.length<.05)return null
 const z=inliers.reduce((s,p)=>s+(p.u-u)*(p.dx-x)+(p.v-v)*(p.dy-y),0)/denom
 const shift=[z*u-x,z*v-y,z]
 return norm(shift)<.14?shift:null
}
export class Revisit {
 constructor(){this.count=0;this.confidence=0}
 check(tracker,frame,rotation,still){
  const path=tracker.path,p=path.at(-1)
  if(!this.anchor||!this.departed){
   if(this.anchor&&norm(sub(p.fused,this.anchor.pos))>.55)this.departed=true
   else if(still)this.anchor={t:p.t,pos:p.fused.slice(),image:frame.image,rotation}
   return
  }
  const a=this.anchor
  if(!still||frame.t-a.t<3500||norm(sub(p.fused,a.pos))>1.3){this.confidence=0;return}
  if(frame.t-(this.lastCheck||0)<100)return
  this.lastCheck=frame.t
  const points=recoverTracks(a.image,frame.image,tracker.K,[1,0,0,0,1,0,0,0,1])
  const shift=matchView(points,tracker.K)
  if(!shift){this.confidence=0;return}
  if(this.prev&&norm(sub(shift,this.prev))>.035)this.confidence=0
  this.prev=shift
  if(++this.confidence<2)return
  const target=add(a.pos,mv(a.rotation,scale(shift,tracker.depth)))
  const correction=sub(target,p.fused)
  const span=path.filter(row=>row.t>=a.t)
  if(span[0].t!==a.t||norm(correction)>1.2)return
  let distance=0
  const distances=span.map((q,i)=>{
   if(i)distance+=norm(sub(q.fused,span[i-1].fused))
   return distance
  })
  if(distance<1.6)return
  // Distribute drift along arc length. Stationary intervals stay stationary.
  span.forEach((q,i)=>{q.fused=add(q.fused,scale(correction,.85*distances[i]/distance))})
  tracker.filter.p=p.fused.slice()
  this.count++;this.anchor=null;this.departed=false;this.confidence=0
 }
}
