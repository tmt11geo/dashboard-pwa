import {MetricSession} from './vio-metric.mjs?v=6'
import {add,sub,scale,norm,dot,mv,zero,identity,mul,exp,log,transpose,matrix,solve} from './vio-math.mjs'
import {Filter} from './vio-filter.mjs?v=4'
import {mounting,integrate} from './vio-sync.mjs?v=5'

// Sparse patch tracks on the 160 x 120 preview. A gyro seed expands search
// range without changing the visual-only baseline.
export function tracks(a,b,K,R=identity){
 const out=[],inv=transpose(R)
 for(let y=14;y<110;y+=14)for(let x=14;x<150;x+=14){
  const u=(x-K[2])/K[0],v=(y-K[5])/K[4],p=mv(inv,[u,v,1])
  const X=Math.round(K[2]+K[0]*p[0]/p[2]),Y=Math.round(K[5]+K[4]*p[1]/p[2])
  if(!(X>=9&&Y>=9&&X<151&&Y<111))continue
  let best=Infinity,second=Infinity,dx,dy
  for(let j=Y-5;j<=Y+5;j++)for(let i=X-5;i<=X+5;i++){
   let cost=0
   for(let h=-2;h<=2;h++)for(let k=-2;k<=2;k++)
    cost+=Math.abs(a[(y+h)*160+x+k]-b[(j+h)*160+i+k])
   if(cost<best){second=best;best=cost;dx=i-x;dy=j-y}
   else second=Math.min(second,cost)
  }
  if(best<720&&best<second*.88)out.push({u,v,dx:dx/K[0],dy:dy/K[4]})
 }
 return out
}
// Linearized pinhole motion field. Translation is displacement / scene depth.
// With a gyro prior, fit translation after exact rotational reprojection.
export function fit(points,R=null,grid=null,K=null){
 if(points.length<12)return null
 const n=R?3:6,rows=[]
 for(const {u,v,dx,dy} of points){
  if(R){
   const [x,y,z]=mv(transpose(R),[u,v,1])
   const xCell=Math.floor((u*K?.[0]+K?.[2])/16),yCell=Math.floor((v*K?.[4]+K?.[5])/15)
   const zInv=grid?.[10*yCell+xCell]??1
   rows.push([[-zInv,0,u*zInv],dx+u-x/z],[[0,-zInv,v*zInv],dy+v-y/z])
  }else rows.push([[-1,0,u,u*v,-1-u*u,v],dx],[[0,-1,v,1+v*v,-u*v,-u],dy])
 }
 let state=Array(n).fill(0),error
 for(let iteration=0;iteration<4;iteration++){
  const A=state.map(()=>Array(n).fill(0)),b=Array(n).fill(0)
  error=0
  for(const [row,y] of rows){
   const e=Math.abs(y-dot(row,state)),weight=Math.min(1,.004/(e||1e-8))
   error+=Math.min(.04,e)
   for(let i=0;i<n;i++){
    b[i]+=row[i]*y*weight
    for(let j=0;j<n;j++)A[i][j]+=row[i]*row[j]*weight
   }
  }
  state=solve(A,b)
  if(!state)return null
 }
 error/=rows.length
 return error<.009&&norm(state)<.25?{d:state.slice(0,3),v:state.slice(3),error,count:points.length}:null
}
import {recoverTracks,LagEstimator,StopSmoother,Revisit} from './vio-refine.mjs'
export class Tracker {
 constructor({K,angle,trim,offset,depth,stepLength,walking=true},buffer){
  this.maps=0;this.metric=new MetricSession(stepLength);this.walking=walking
  this.initialDepth=depth;this.K=K;this.M=mounting(angle,trim);this.offset=offset;this.depth=depth
  this.buffer=buffer;this.filter=new Filter();this.visual=zero();this.R=identity
  this.gyroQ=[1,0,0,0];this.revisit=new Revisit();this.lag=new LagEstimator(offset);this.smoother=new StopSmoother();this.outage=0;this.segment=0;this.pairs=[];this.path=[];this.total=0;this.fused=0;this.lost=0
 }
 step(frame){
  const last=this.last;this.last=frame
  if(!last)return
  this.total++
  const dt=(frame.t-last.t)/1000,F=this.filter
  const sampleTime=frame.t+this.offset
  const samples=dt<.25&&this.buffer.interval(this.lastSampleTime??last.t+this.offset,sampleTime,this.M,true)
  this.lastSampleTime=sampleTime
  const gyro=samples?integrate(samples,F.bg):null
  const before=matrix(F.q)
  const points=dt<.25?tracks(last.image,frame.image,this.K):[]
  const visual=fit(points)
  if(visual){
   this.visual=add(this.visual,mv(this.R,scale(visual.d,this.initialDepth)))
   this.R=mul(this.R,exp(visual.v))
   this.pairs.push({start:last.t,end:frame.t,v:visual.v})
   if(this.pairs.length>180)this.pairs.shift()
  }else this.lost++
  const start=F.p.slice()
  let dv=null,rate=null,still=false,accepted=false,turn=0
  if(!gyro){
   this.gyroQ=[1,0,0,0];this.legR=null;this.segment++;F.window=[];F.still=false
   this.outage+=dt
   if(this.outage>.25||dt>.18){F.gravity=null;F.v=zero()}
   if(visual){F.p=add(F.p,mv(before,scale(visual.d,this.depth)));F.q=product(F.q,delta(visual.v))}
  }else{
   turn=norm(log(gyro))
   this.gyroQ=product(this.gyroQ,delta(log(gyro)))
   const hasAccel=samples.every(s=>s.a)

   let raw=zero()
   let imuR=this.legR||before
   for(const {w,a,dt} of samples){
    this.outage=a?0:this.outage+dt
    if(this.outage>.25)F.gravity=null
    if(a){
     raw=add(raw,scale(mv(mul(imuR,exp(scale(w,dt/2))),a),dt))
     F.propagate(w,a,dt)
    }
    else {
     F.q=product(F.q,delta(scale(sub(w,F.bg),dt)))
     F.p=add(F.p,scale(F.v,dt));F.window=[];F.still=false
    }
    imuR=mul(imuR,exp(scale(w,dt)))
   }
   this.legR=imuR
   if(hasAccel&&F.gravity)dv=sub(raw,scale(F.gravity,dt))
   const initial=tracks(last.image,frame.image,this.K,gyro)
   const grid=frame.grid
   if(grid!=null){
    if(!Array.isArray(grid)||grid.length!==80||!grid.every(v=>Number.isFinite(v)&&v>=.5&&v<=1.8))throw Error('Invalid depth grid')
    this.maps++
   }
   let flow=fit(initial,gyro,grid,this.K),matched=initial
   if(!flow||turn>.035||initial.length<24){
    const wide=recoverTracks(last.image,frame.image,this.K,gyro)
    const refined=fit(wide,gyro,grid,this.K)
    if(refined&&(!flow||wide.length>initial.length)){flow=refined;matched=wide}
   }
   if(flow){
    rate=mv(before,scale(flow.d,1/dt))
    const vel=scale(rate,this.depth)
    const sigma=.035+this.depth*(flow.error+.002)/dt*Math.sqrt(35/flow.count)+turn*1.6
    const rotation=visual&&norm(sub(visual.v,log(gyro)))<.035?mul(before,exp(visual.v)):null
    still=F.still&&turn<.006&&norm(flow.d)<.004
    accepted=F.observe(vel,rotation,sigma,still)
    if(accepted)this.fused++
    if(still&&accepted){
     F.v=zero();F.p=start;this.legR=null
     const mean=scale(F.window.reduce((s,p)=>add(s,sub(p.a,F.ba)),zero()),1/F.window.length)
     if(norm(mean)>8)F.gravity=mv(matrix(F.q),scale(mean,9.80665/norm(mean)))
    }
    this.offset=this.lag.push(this.buffer,this.M,last.t,frame.t,matched,this.offset)
   }
  }
  const point={t:frame.t,visual:this.visual.slice(),fused:F.p.slice(),gyro:!!gyro,visualOK:!!visual,
   gravity:!!F.gravity,accepted,still,depth:this.depth,offset:this.offset}
  const leg=this.smoother.rows
  this.smoother.push(this,{dt,dv,flow:accepted?rate:null,start,point,turn},still&&accepted)
  if(this.walking&&still&&accepted&&dt<=.2&&leg.length<=150)this.metric.stop(this,leg,sampleTime)
  else if(this.walking)this.metric.update(this,this.smoother.rows,sampleTime)
  point.fused=F.p.slice()
  this.path.push(point)
  this.revisit.check(this,frame,matrix(F.q),still&&accepted)
  if(this.path.length>1800)this.path.shift()
  this.valid=!!gyro
 }
}
import {product,delta} from './vio-math.mjs'
