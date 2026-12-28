import {add,sub,norm,mul,mv,scale,transpose,exp,log,zero} from './vio-math.mjs'

function inverse(p){
 const r=transpose(p.r)
 return {r,t:scale(mv(r,p.t),-1/p.s),s:1/p.s}
}
function compose(a,b){
 return {r:mul(a.r,b.r),s:a.s*b.s,t:add(a.t,scale(mv(a.r,b.t),a.s))}
}
function error(a,b){
 const t=sub(b.t,a.t),r=log(mul(transpose(a.r),b.r)),s=Math.log(b.s/a.s)
 return {t,r,s,cost:norm(t)**2+norm(r)**2+s*s}
}
// Robust simultaneous local relaxation in Sim(3), with the first pose fixed.
export function optimize(poses,edges,anchor){
 const loss=ps=>edges.reduce((sum,e)=>sum+e.weight*Math.log1p(error(ps[e.b],compose(ps[e.a],e.pose)).cost/.0025),0)
 const before=loss(poses)
 let after=before
 for(let iteration=0;iteration<30;iteration++){
  const sums=poses.map(()=>({t:zero(),r:zero(),s:0,w:0}))
  function accumulate(i,target,weight){
   const d=error(poses[i],target),w=weight/(1+d.cost/.0025),x=sums[i]
   x.t=add(x.t,scale(d.t,w));x.r=add(x.r,scale(d.r,w));x.s+=w*d.s;x.w+=w
  }
  for(const e of edges){
   accumulate(e.b,compose(poses[e.a],e.pose),e.weight)
   accumulate(e.a,compose(poses[e.b],inverse(e.pose)),e.weight)
  }
  const next=poses.map((p,i)=>{
   const x=sums[i]
   if(!x.w||i===anchor)return p
   const k=.48/x.w
   return {r:mul(p.r,exp(scale(x.r,k))),t:add(p.t,scale(x.t,k)),s:p.s*Math.exp(x.s*k)}
  })
  const cost=loss(next)
  if(!(cost<after)||next.some(p=>p&&(p.s<.15||p.s>6)))break
  poses=next;after=cost
 }
 return {poses,before,after}
}
export function quality(r){
 const d=r.diagnostics
 return d.inlierRatio/(1+d.reprojectionPx+20*d.normalizedError)
}
export function refine(frames,placed,results,pairs,match,progress){
 const edges=[],seen=new Set(),poses=frames.map(f=>f.pose)
 let loops=0
 function edge(a,b,r,tree){
  const key=[a,b].sort((a,b)=>a-b).join(':')
  if(seen.has(key)||!r?.ok)return
  if(!tree){
   // New edges must use the actual depth parameterization of both nodes.
   if(r.shift!==frames[b].shift){
    progress({stage:'verify',index:b,reference:a,placed:placed.length})
    r=match(frames[a],frames[b])
    if(!r.ok)return
   }
   const d=error(poses[b],compose(poses[a],r.pose))
   if(norm(d.t)>.12||norm(d.r)>.12||Math.abs(d.s)>.16||Math.abs(frames[b].shift-r.shift)>.1||r.diagnostics.inlierRatio<.7)return
   if(Math.abs(a-b)>2)loops++
  }
  seen.add(key);edges.push({a,b,pose:r.pose,weight:quality(r)})
 }
 for(const i of placed){
  const j=results[i].reference
  if(j!=null)edge(j,i,pairs.get(j+':'+i),true)
 }
 // Bound wide searches on mobile. Check non-neighbours for revisits.
 for(const i of placed){
  const refs=placed.filter(j=>j<i-2).sort((a,b)=>norm(sub(poses[i].t,poses[a].t))-norm(sub(poses[i].t,poses[b].t)))
  for(const j of refs.slice(0,2)){
   const key=j+':'+i
   if(!pairs.has(key)){
    progress({stage:'loop',index:i,reference:j,placed:placed.length})
    pairs.set(key,match(frames[j],frames[i]))
   }
  }
 }
 for(const [key,r] of pairs){
  const [a,b]=key.split(':').map(Number)
  if(poses[a]&&poses[b])edge(a,b,r,false)
 }
 const out=optimize(poses,edges,placed[0])
 for(const i of placed)frames[i].pose=out.poses[i]
 return {edges:edges.length,loops,before:out.before,after:out.after}
}
