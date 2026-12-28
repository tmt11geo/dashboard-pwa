import {add,sub,scale,norm,mul,mv,exp,log,transpose,identity,finite3,zero,skew,solve} from './vio-math.mjs'

// Camera coordinates right, down, forward. Rear camera, natural portrait device.
export function mounting(angle,trim=zero()){
 return mul(exp(trim),mul([1,0,0,0,-1,0,0,0,-1],exp([0,0,-angle*Math.PI/180])))
}
export class BufferIMU {
 constructor(){this.g=[];this.a=[]}
 push(key,t,v){
  const list=this[key]
  if(!Number.isFinite(t)||!finite3(v)||t<=(list.at(-1)?.t??-Infinity))return
  list.push({t,v})
  while(list.length>5000||list[0].t<t-65000)list.shift()
 }
 sample(list,t,bridge=false,limit=80){
  let i=0,j=list.length
  while(i<j){const m=(i+j)>>1;if(list[m].t<t)i=m+1;else j=m}
  const a=list[i-1],b=list[i]
  if(!a||!b)return Math.abs((a||b)?.t-t)<=22?(a||b).v:null
  if(b.t-a.t>limit){
   // Interpolate a single short dropout only when both brackets agree.
   if(!bridge||b.t-a.t>135||norm(sub(a.v,b.v))>(list===this.a?1.2:.35))return null
  }
  return add(a.v,scale(sub(b.v,a.v),(t-a.t)/(b.t-a.t)))
 }
 interval(start,end,M=identity,bridge=false){
  if(!(end>start&&end-start<=5000))return null
  const times=[end]
  for(let i=this.g.length-1;i>=0&&this.g[i].t>start;i--)
   if(this.g[i].t<end)times.push(this.g[i].t)
  times.push(start);times.reverse()
  if(bridge)for(let i=times.length-1;i>0;i--){
   if(times[i]-times[i-1]>80)times.splice(i,0,(times[i]+times[i-1])/2)
  }
  const out=[]
  for(let i=1;i<times.length;i++){
   const t=times[i],u=times[i-1],a=this.sample(this.a,(u+t)/2,bridge)
   const w0=this.sample(this.g,u,bridge),w1=this.sample(this.g,t,bridge)
   if(!w0||!w1||t-u>80)return null
   out.push({dt:(t-u)/1000,w:mv(M,scale(add(w0,w1),.5)),a:a&&mv(M,a)})
  }
  return out
 }
}
export function integrate(samples,bias=zero()){
 return samples?.reduce((r,x)=>mul(r,exp(scale(sub(x.w,bias),x.dt))),identity)
}
// Fit gyro-to-camera rotation by linearised hand-eye residuals at each clock offset.
export function calibrate(buffer,pairs,angle){
 let best=null
 const selected=pairs.filter(p=>norm(p.v)>.006&&norm(p.v)<.18)
 if(selected.length<12)return null
 for(let offset=-120;offset<=60;offset+=4){
  const rows=[]
  for(const p of selected){
   const R=integrate(buffer.interval(p.start+offset,p.end+offset,mounting(angle)))
   if(R)rows.push([log(R),p.v])
  }
  if(rows.length<selected.length*.9)continue
  let trim=zero(),valid=true
  for(let iter=0;iter<4;iter++){
   const H=Array(9).fill(0),b=zero()
   for(const [w,v] of rows){
    const u=mv(exp(trim),w),J=scale(skew(u),-1),e=sub(v,u)
    const weight=Math.min(1,.008/(norm(e)||1e-8))
    mul(transpose(J),J).forEach((x,i)=>H[i]+=weight*x)
    mv(transpose(J),e).forEach((x,i)=>b[i]+=weight*x)
   }
   const tr=H[0]+H[4]+H[8]
   const det=H[0]*(H[4]*H[8]-H[5]**2)-H[1]*(H[1]*H[8]-H[5]*H[2])+H[2]*(H[1]*H[5]-H[4]*H[2])
   if(det<.003*tr**3||!tr){valid=false;break}
   const d=solve([H.slice(0,3),H.slice(3,6),H.slice(6)],b)
   if(!d){valid=false;break}
   trim=add(trim,d)
  }
  if(!valid||norm(trim)>.35)continue
  const err=Math.sqrt(rows.reduce((s,[w,v])=>s+Math.min(.03,norm(sub(mv(exp(trim),w),v)))**2,0)/rows.length)
  if(!best||err<best.err)best={trim,offset,err}
 }
 return best?.err<.012?best:null
}
// The existing relief code reflects camera Y. Use S R S, not S R.
export function prior(a,b){
 if(!a||!b||a.run!==b.run||a.segment!==b.segment||!a.run||Math.abs(a.t-b.t)>5000||
  ![a,b].every(x=>Number.isFinite(x.t)&&Array.isArray(x.q)&&x.q.length===4&&x.q.every(Number.isFinite)&&Math.abs(norm(x.q)-1)<1e-5))return null
 const flip=[1,0,0,0,-1,0,0,0,1]
 return mul(flip,mul(mul(transpose(matrix(a.q)),matrix(b.q)),flip))
}
import {matrix} from './vio-math.mjs'
export function project(K,R,x,y){
 const p=mv(R,[(x-K[2])/K[0],(K[5]-y)/K[4],1])
 return [K[2]+K[0]*p[0]/p[2],K[5]-K[4]*p[1]/p[2]]
}
export function warp(image,K,R,size=72){
 if(!R||!K)return image
 const result=image.slice(),inv=transpose(R)
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const [u,v]=project(K,inv,x,y),i=Math.floor(u),j=Math.floor(v)
  if(i<0||j<0||i>=size-1||j>=size-1)continue
  const k=j*size+i,a=u-i,b=v-j
  result[y*size+x]=(1-b)*((1-a)*image[k]+a*image[k+1])+b*((1-a)*image[k+size]+a*image[k+size+1])
 }
 return result
}
