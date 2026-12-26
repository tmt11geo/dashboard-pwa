import {add,sub,scale,norm,mv,mul,exp,identity,zero} from './vio-math.mjs'

const median=a=>a.slice().sort((x,y)=>x-y)[Math.floor(a.length/2)]
// Use local sample timing for the metric estimators only. Never relax the
// live filter's propagation checks. Penalize both missing time and peak gap.
export function timing(list,start,end){
 const gaps=[]
 for(let i=list.length-1;i>0&&list[i].t>start;i--){
  if(list[i-1].t<end)gaps.push(list[i].t-list[i-1].t)
 }
 const period=gaps.length?(end-start)/gaps.length:Infinity
 const limit=Math.min(180,Math.max(120,6*period))
 const maxGap=Math.max(0,...gaps)
 const missing=gaps.reduce((s,x)=>s+Math.max(0,x-2*period),0)/(end-start)
 const quality=!gaps.length?0:Math.exp(-3*missing-.45*Math.max(0,maxGap/limit-.5))
 return {limit,maxGap,quality}
}

// Integrate at accelerometer timestamps in the initial sensor frame. Imposing
// zero terminal velocity cancels constant gravity and constant world bias.
export function inertial(b,start,end){
 const aTime=timing(b.a,start,end),gTime=timing(b.g,start,end)
 if(aTime.maxGap>aTime.limit||gTime.maxGap>gTime.limit)return null
 const times=[start,...b.a.filter(s=>s.t>start&&s.t<end).map(s=>s.t),end]
 let R=identity,v=zero(),p=zero(),a=b.sample(b.a,start,false,aTime.limit)
 if(!a||end<=start)return null
 for(let i=1;i<times.length;i++){
  const t=times[i],u=times[i-1],dt=(t-u)/1000
  const w=b.sample(b.g,(t+u)/2,false,gTime.limit),next=b.sample(b.a,t,false,aTime.limit)
  if(!w||!next||dt*1000>aTime.limit)return null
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
 const a=[],peaks=[],{limit}=timing(b.a,start,end)
 for(let t=start;t<=end;t+=25){
  const v=b.sample(b.a,t,false,limit)
  a.push(v?norm(v):NaN)
 }
 const s=a.map((_,i)=>a.slice(Math.max(0,i-2),i+3).reduce((x,y)=>x+y,0)/Math.min(i+3,5,a.length-i+2))
 for(let i=4;i<s.length-4;i++){
  if(!Number.isFinite(s[i])||s[i]<10.05||s[i]<=s[i-1]||s[i]<s[i+1])continue
  const t=start+25*i,w=b.sample(b.g,t,false,limit)
  const swing=s[i]-Math.max(Math.min(...s.slice(Math.max(0,i-16),i).filter(Number.isFinite)),Math.min(...s.slice(i+1,i+17).filter(Number.isFinite)))
  if((w&&norm(w)>.6)||swing<.35)continue
  if(t-peaks.at(-1)?.t<400){
   if(peaks.at(-1).swing>=swing)continue
   peaks.pop()
  }
  peaks.push({t,swing})
 }
 // Preserve supported cadence on either side of a dropout. Never invent
 // steps during a missing interval or count isolated peaks as a walk.
 const runs=[]
 for(const peak of peaks){
  if(!runs.length||peak.t-runs.at(-1).at(-1).t>1200)runs.push([])
  runs.at(-1).push(peak)
 }
 const valid=runs.filter(run=>run.length>=3).flat()
 if(!valid.length)return null
 const length=Number.isFinite(step)&&step>=.2&&step<=1.2?step:Math.min(.9,.43*median(valid.map(p=>p.swing))**.25)
 return {steps:valid.length,distance:valid.length*length}
}

export class MetricSession {
 constructor(step){this.step=step;this.history=[];this.factor=1;this.steps=0;this.distance=0;this.legs=[]}
 // Provisional estimates use completed steps only. The preview is separate
 // from filter state and always recomputed from the original trajectory.
 update(tracker,rows,end){
  if(!rows.length){this.live=null;return}
  if(this.live?.first!==rows[0])this.live={first:rows[0],factor:1,time:-Infinity}
  const live=this.live
  if(end-live.time<250)return
  live.time=end
  const leg=this.measure(tracker,rows,end,false)
  live.walk=leg?.steps?leg:null
  const target=leg?.factor??1
  live.factor+=.35*(target-live.factor)
 }
 preview(path){
  if(!this.live||this.live.factor===1)return path
  const {first,factor}=this.live
  return path.map(p=>p.t<first.point.t?p:{...p,fused:add(first.start,scale(sub(p.fused,first.start),factor))})
 }
 measure(tracker,rows,end,final){
  if(rows.length<8||rows.some(r=>r.dt>.2))return
  const start=rows[0].point.t-rows[0].dt*1000+rows[0].point.offset
  if(end-start<1200||end-start>12000)return
  const b=tracker.buffer,imu=final?inertial(b,start,end):null
  const walk=gait(b,start,end,this.step)
  const d=norm(sub(tracker.filter.p,rows[0].start))
  const a=timing(b.a,start,end),g=timing(b.g,start,end)
  const leg={imu,d,...walk,gap:Math.max(a.maxGap,g.maxGap)}
  const coverage=rows.filter(r=>r.flow).length/rows.length
  if(!walk||d<.45||coverage<.65||rows.reduce((s,r)=>s+r.turn,0)>2.5)return leg
  // Count partial walks, but don't equate their distance to a whole leg.
  if(a.maxGap>a.limit||g.maxGap>350||g.quality<.25)return leg
  const ratio=walk.distance/d
  if(ratio<.5||ratio>2.5)return leg
  // Relative reliability weights, not calibrated probabilities. Long gaps
  // matter more to double integration than to cadence. Downweight an
  // inertial estimate that disagrees strongly with both other sources.
  const measured=Number.isFinite(this.step)&&this.step>=.2&&this.step<=1.2
  // More repeated steps reduce random stride error. Cap the gain because
  // a systematic error in the step-length model will persist.
  const steps=(measured?8:2)*a.quality*Math.min(1.6,Math.sqrt(walk.steps/4))

  const disagree=imu>0?Math.max(0,Math.log(Math.min(d,walk.distance)/imu),Math.log(imu/Math.max(d,walk.distance))):Infinity
  const motion=imu>0&&imu/d>.3&&imu/d<2.5?1.2*a.quality*g.quality/(1+(disagree/.3)**2):0
  // The baseline already contains inertial observations. Split a shared
  // weight between it and integration to limit double counting.
  const visual=coverage/(1+motion),integration=visual*motion
  const sum=visual+steps+integration
  leg.weights=[visual/sum,steps/sum,integration/sum]
  const estimate=(steps*Math.log(ratio)+(integration?integration*Math.log(imu/d):0))/sum
  const history=[...this.history,estimate].slice(-7).sort((a,b)=>a-b)
  const mid=(history.length-1)/2
  const center=(history[Math.floor(mid)]+history[Math.ceil(mid)])/2
  leg.factor=Math.exp(.8*center+.2*estimate)
  if(final){
   this.history.push(estimate)
   if(this.history.length>7)this.history.shift()
  }
  return leg
 }
 stop(tracker,rows,end){
  this.live=null
  const leg=this.measure(tracker,rows,end,true)
  if(!leg)return
  this.legs.push(leg)
  if(this.legs.length>32)this.legs.shift()
  this.steps+=leg.steps||0;this.distance+=leg.distance||0
  if(!leg.factor)return
  this.factor=leg.factor
  const origin=rows[0].start
  const adjust=p=>add(origin,scale(sub(p,origin),leg.factor))
  for(const r of rows)r.point.fused=adjust(r.point.fused)
  tracker.filter.p=adjust(tracker.filter.p)
 }
}
