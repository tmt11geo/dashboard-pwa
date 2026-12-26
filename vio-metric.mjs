import {add,sub,scale,norm,mv,mul,exp,identity,zero} from './vio-math.mjs'

const median=a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)]
// Integrate at accelerometer timestamps in the initial sensor frame. Imposing
// zero terminal velocity cancels constant gravity and constant world bias.
export function inertial(b,start,end){
 const times=[start,...b.a.filter(s=>s.t>start&&s.t<end).map(s=>s.t),end]
 let R=identity,v=zero(),p=zero(),a=b.sample(b.a,start,false,135)
 if(!a||end<=start)return null
 for(let i=1;i<times.length;i++){
  const t=times[i],u=times[i-1],dt=(t-u)/1000
  const w=b.sample(b.g,(t+u)/2,false,135),next=b.sample(b.a,t,false,135)
  if(!w||!next||dt>.135)return null
  R=mul(R,exp(scale(w,dt)))
  const n=mv(R,next),dv=scale(add(a,n),dt/2)
  p=add(p,scale(add(v,scale(dv,.5)),dt))
  v=add(v,dv);a=n
 }
 return norm(sub(p,scale(v,(end-start)/2000)))
}
// Smooth acceleration magnitude at 40 Hz, suppress double peaks and pivots.
// The fourth-root gain is a heuristic unless measured step length is supplied.
export function gait(b,start,end,step){
 const a=[],peaks=[]
 for(let t=start;t<=end;t+=25){
  const v=b.sample(b.a,t,false,135)
  if(!v)return null
  a.push(norm(v))
 }
 const s=a.map((_,i)=>a.slice(Math.max(0,i-2),i+3).reduce((x,y)=>x+y,0)/Math.min(i+3,5,a.length-i+2))
 for(let i=4;i<s.length-4;i++){
  if(s[i]<10.05||s[i]<=s[i-1]||s[i]<s[i+1])continue
  const t=start+25*i,w=b.sample(b.g,t,false,135)
  const swing=s[i]-Math.max(Math.min(...s.slice(Math.max(0,i-16),i)),Math.min(...s.slice(i+1,i+17)))
  if(!w||norm(w)>.6||swing<.35)continue
  if(t-peaks.at(-1)?.t<400){
   if(peaks.at(-1).swing>=swing)continue
   peaks.pop()
  }
  peaks.push({t,swing})
 }
 if(peaks.length<3||peaks.some((p,i)=>i&&p.t-peaks[i-1].t>1200))return null
 const length=Number.isFinite(step)&&step>=.2&&step<=1.2?step:Math.min(.9,.43*median(peaks.map(p=>p.swing))**.25)
 return {steps:peaks.length,distance:peaks.length*length}
}

export class MetricSession {
 constructor(step){this.step=step;this.history=[];this.factor=1;this.steps=0;this.distance=0;this.legs=[]}
 stop(tracker,rows,end){
  if(rows.length<8||rows.some(r=>r.dt>.2)||rows.reduce((s,r)=>s+r.turn,0)>2.5)return
  const start=rows[0].point.t-rows[0].dt*1000+rows[0].point.offset
  if(end-start<1200||end-start>12000)return
  const b=tracker.buffer,imu=inertial(b,start,end)
  const walk=gait(b,start,end,this.step)
  const origin=rows[0].start,d=norm(sub(tracker.filter.p,origin))
  const leg={imu,d,...walk}
  this.legs.push(leg)
  if(this.legs.length>32)this.legs.shift()
  if(!walk)return
  this.steps+=walk.steps;this.distance+=walk.distance
  if(imu==null||d<.45||imu/d<.3||imu/d>2.5||rows.filter(r=>r.flow).length<rows.length*.65)return
  const ratio=walk.distance/d
  if(ratio<.5||ratio>2.5)return
  // Estimate a session scale on completed straight legs only. Keep the
  // inertial baseline independent and reduce trust in unmeasured gait.
  this.history.push(Math.log(ratio))
  if(this.history.length>7)this.history.shift()
  const sorted=this.history.slice().sort((a,b)=>a-b),mid=(sorted.length-1)/2
  const center=(sorted[Math.floor(mid)]+sorted[Math.ceil(mid)])/2
  this.factor=Math.exp(center*(Number.isFinite(this.step)&&this.step>=.2&&this.step<=1.2 ? .9 : .65))
  leg.factor=this.factor
  const adjust=p=>add(origin,scale(sub(p,origin),this.factor))
  for(const r of rows)r.point.fused=adjust(r.point.fused)
  tracker.filter.p=adjust(tracker.filter.p)
 }
}
