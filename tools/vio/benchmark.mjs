// Run from the repository root with one or more local preview JSON files.
// Optional VIO_ROOT selects a separate checkout for side-by-side testing.
import {readFileSync,writeFileSync} from 'node:fs'
import {resolve,basename} from 'node:path'
import {pathToFileURL} from 'node:url'
const load=name=>import(pathToFileURL(resolve(process.env.VIO_ROOT||'.',name+'.mjs')))
const {replay}=await load('vio-lab')
const {norm,sub,zero}=await load('vio-math')
// Only the previous lab needs instrumentation. Compare successful velocity
// corrections rather than the old counter of attempted observations.
if(!('matchView' in (await load('vio-refine').catch(()=>({}))))){
 const {Tracker}=await load('vio-track'),{Filter}=await load('vio-filter')
 const step=Tracker.prototype.step,correct=Filter.prototype.correct
 let updates=0
 Filter.prototype.correct=function(...args){
  const ok=correct.apply(this,args)
  if(ok&&args[0]===3)updates++
  return ok
 }
 Tracker.prototype.step=function(frame){
  const n=updates
  step.call(this,frame)
  const row=this.path.at(-1)
  if(row)Object.assign(row,{gravity:!!this.filter.gravity,accepted:updates>n})
 }
}
const round=x=>Math.round(x*1000)/1000
for(const file of process.argv.slice(2)){
 const data=JSON.parse(readFileSync(file,'utf8'))
 if(process.env.VIO_FOCAL)for(const i of [0,4])data.config.K[i]*=Number(process.env.VIO_FOCAL)
 if(process.env.VIO_NO_WALK)data.config.walking=false
 const begin=performance.now(),r=replay(data),elapsed=performance.now()-begin
 const path=r.path.map(p=>({...p,t:(p.t-data.frames[0].t)/1000}))
 function metrics(start,end){
  let last=zero(),origin=last,horizontal=0,length=0,n=0,gravity=0,accepted=0,aligned=0
  for(const p of path){
   if(p.t<start){origin=last=p.fused;continue}
   if(p.t>=end)break
   const d=sub(p.fused,last)
   last=p.fused;horizontal+=Math.hypot(d[0],d[2]);length+=norm(d)
   n++;gravity+=p.gravity;accepted+=p.accepted;aligned+=p.gyro
  }
  const d=sub(last,origin)
  return {n,aligned,accepted,gravity,gap:round(norm(d)),xzGap:round(Math.hypot(d[0],d[2])),horizontal:round(horizontal),length:round(length)}
 }
 const intervals=JSON.parse(process.env.VIO_WINDOWS||'[]')
 console.log(JSON.stringify({file:basename(file),msPerPair:round(elapsed/path.length),...metrics(0,Infinity),legs:r.metric?.legs,closures:r.revisit?.count,fits:r.smoother?.fits,depth:r.depth,offset:r.offset,windows:intervals.map(([s,e])=>metrics(s,e))}))
 if(process.env.VIO_OUT)writeFileSync(resolve(process.env.VIO_OUT,basename(file)),JSON.stringify(path),{flag:'wx'})
}
