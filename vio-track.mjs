import {add,sub,scale,norm,dot,mv,zero,identity,mul,exp,log,transpose,matrix,solve} from './vio-math.mjs'
import {Filter} from './vio-filter.mjs'
import {mounting,integrate} from './vio-sync.mjs'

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
export function fit(points,R=null){
 if(points.length<12)return null
 const n=R?3:6,rows=[]
 for(const {u,v,dx,dy} of points){
  if(R){
   const [x,y,z]=mv(transpose(R),[u,v,1])
   rows.push([[-1,0,u],dx+u-x/z],[[0,-1,v],dy+v-y/z])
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
export class Tracker {
 constructor({K,angle,trim,offset,depth},buffer){
  this.K=K;this.M=mounting(angle,trim);this.offset=offset;this.depth=depth
  this.buffer=buffer;this.filter=new Filter();this.visual=zero();this.R=identity
  this.gyroQ=[1,0,0,0];this.segment=0;this.pairs=[];this.path=[];this.fused=0;this.lost=0
 }
 step(frame){
  const last=this.last;this.last=frame
  if(!last)return
  const dt=(frame.t-last.t)/1000,F=this.filter
  const samples=dt<.25&&this.buffer.interval(last.t+this.offset,frame.t+this.offset,this.M)
  const gyro=samples?integrate(samples,F.bg):null
  const before=matrix(F.q)
  const points=dt<.25?tracks(last.image,frame.image,this.K):[]
  const visual=fit(points)
  if(visual){
   this.visual=add(this.visual,mv(this.R,scale(visual.d,this.depth)))
   this.R=mul(this.R,exp(visual.v))
   this.pairs.push({start:last.t,end:frame.t,v:visual.v})
   if(this.pairs.length>180)this.pairs.shift()
  }else this.lost++
  if(!gyro){
   this.gyroQ=[1,0,0,0];this.segment++;F.window=[];F.still=false;F.v=zero();F.gravity=null
   if(visual){F.p=add(F.p,mv(before,scale(visual.d,this.depth)));F.q=product(F.q,delta(visual.v))}
  }else{
   // Keep the scanner prior independent of preview visual corrections.
   this.gyroQ=product(this.gyroQ,delta(log(gyro)))
   for(const {w,a,dt} of samples){
    if(a)F.propagate(w,a,dt)
    else {F.q=product(F.q,delta(scale(sub(w,F.bg),dt)));F.gravity=null;F.window=[];F.still=false}
   }
   const flow=fit(tracks(last.image,frame.image,this.K,gyro),gyro)
   if(flow){
    const vel=mv(before,scale(flow.d,this.depth/dt))
    const sigma=.035+this.depth*(flow.error+.002)/dt*Math.sqrt(35/flow.count)
    const rotation=visual&&norm(sub(visual.v,log(gyro)))<.035?mul(before,exp(visual.v)):null
    F.observe(vel,rotation,sigma,norm(flow.d)<.0025&&norm(log(gyro))<.002)
    this.fused++
   }
  }
  this.path.push({t:frame.t,visual:this.visual.slice(),fused:F.p.slice(),gyro:!!gyro,visualOK:!!visual})
  if(this.path.length>1800)this.path.shift()
  this.valid=!!gyro
 }
}
import {product,delta} from './vio-math.mjs'
