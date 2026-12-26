import {add,sub,scale,norm,unit,zero,mv,mul,skew,identity,delta,product,matrix,transpose,log} from './vio-math.mjs'

// Right attitude error. State order p, v, theta, bg, ba. SI units.
const size=15
const rows=fn=>Array.from({length:size},(_,i)=>Float64Array.from({length:size},(_,j)=>fn(i,j)))
const initial=[.001,.1,.015,.008,.18]
const noise=[0,.18,.007,.0004,.007]
export class Filter {
 constructor(){
  this.q=[1,0,0,0];this.p=zero();this.v=zero();this.bg=zero();this.ba=zero()
  this.P=rows((i,j)=>i===j?initial[Math.floor(i/3)]**2:0)
  this.window=[];this.rejected=0;this.still=false
 }
 propagate(w,a,dt){
  if(!(dt>0&&dt<=.1))return false
  const omega=sub(w,this.bg),f=sub(a,this.ba)
  const R=matrix(product(this.q,delta(scale(omega,dt/2))))
  this.q=product(this.q,delta(scale(omega,dt)))
  const acceleration=this.gravity?sub(mv(R,f),this.gravity):zero()
  this.p=add(this.p,scale(add(this.v,scale(acceleration,dt/2)),dt))
  this.v=add(this.v,scale(acceleration,dt))
  // Sparse F P F' with first-order transition blocks.
  const blocks=[[0,3,identity],[3,6,scale(mul(R,skew(f)),-1)],[3,12,scale(R,-1)],
   [6,6,scale(skew(omega),-1)],[6,9,scale(identity,-1)]]
  const P=this.P,T=P.map(r=>r.slice())
  for(const [i,j,B] of blocks)for(let k=0;k<9;k++){
   const row=T[i+Math.floor(k/3)],src=P[j+k%3]
   for(let h=0;h<size;h++)row[h]+=dt*B[k]*src[h]
  }
  for(let h=0;h<size;h++)P[h].set(T[h])
  for(const [i,j,B] of blocks)for(let k=0;k<9;k++)
   for(let h=0;h<size;h++)P[h][i+Math.floor(k/3)]+=dt*B[k]*T[h][j+k%3]
  for(let h=0;h<size;h++)P[h][h]+=dt*noise[Math.floor(h/3)]**2
  this.window.push({a,w,dt})
  if(this.window.length>120)this.window.shift()
  while(this.window.length>1&&this.window.slice(1).reduce((s,x)=>s+x.dt,0)>.38)this.window.shift()
  const avg=k=>scale(this.window.reduce((s,x)=>add(s,x[k]),zero()),1/this.window.length)
  const A=avg('a'),W=avg('w')
  this.still=this.window.reduce((s,x)=>s+x.dt,0)>.35&&Math.abs(norm(A)-9.81)<.35&&
   norm(W)<.045&&this.window.every(x=>norm(x.w)<.1&&norm(sub(x.a,A))<.38)&&
   this.window.reduce((s,x)=>s+norm(sub(x.a,A))**2,0)/this.window.length<.035
  if(this.still&&!this.gravity){
   this.bg=W;this.ba=sub(A,scale(unit(A),9.80665))
   this.gravity=mv(matrix(this.q),sub(A,this.ba))
   this.v=zero()
  }
  return true
 }
 // Sequential scalar corrections with vector innovation gate.
 correct(index,innovation,sigma){
  const P=this.P,variance=sigma*sigma
  if(innovation.reduce((s,x,i)=>s+x*x/(P[index+i][index+i]+variance),0)>16){
   this.rejected++;return false
  }
  const dx=new Float64Array(size)
  for(let k=0;k<3;k++){
   const j=index+k,row=P[j].slice(),S=row[j]+variance,residual=innovation[k]-dx[j]
   for(let i=0;i<size;i++){
    const gain=row[i]/S
    dx[i]+=gain*residual
    for(let h=0;h<size;h++)P[i][h]-=gain*row[h]
   }
  }
  for(const [key,i] of [['p',0],['v',3],['bg',9],['ba',12]])this[key]=add(this[key],dx.slice(i,i+3))
  this.q=product(this.q,delta(dx.slice(6,9)))
  return true
 }
 observe(velocity,rotation,sigma,staticImage){
  if(rotation)this.correct(6,log(mul(transpose(matrix(this.q)),rotation)),.008+sigma*.04)
  if(this.still&&staticImage){
   const ok=this.correct(3,scale(this.v,-1),.012)
   const average=k=>scale(this.window.reduce((s,p)=>add(s,p[k]),zero()),1/this.window.length)
   const w=average('w'),a=average('a')
   this.correct(9,sub(w,this.bg),.004)
   if(this.gravity)this.correct(12,sub(sub(a,mv(transpose(matrix(this.q)),this.gravity)),this.ba),.14)
   return ok
  }else if(velocity)return this.correct(3,sub(velocity,this.v),sigma)
 }
}
