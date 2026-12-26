import test from 'node:test'
import assert from 'node:assert/strict'
import {exp,log,norm,sub,zero,identity,delta,mv} from '../vio-math.mjs'
import {BufferIMU,prior,integrate,calibrate,mounting,warp} from '../vio-sync.mjs'
import {Filter} from '../vio-filter.mjs'
import {fit,tracks} from '../vio-track.mjs'
import {optimize} from '../vio-graph.mjs'
import {replay} from '../vio-lab.mjs'
import {stitchFrames,saveSession,loadSession} from '../scan-session-core.js'
import {render} from './fixtures/scan-render.mjs'
import {scaledIntrinsics} from '../depth-calibration-core.js'

const K=[130,0,80,0,130,60,0,0,1]
const near=(x,y,tol=1e-6)=>assert.ok(norm(sub(x,y))<tol,JSON.stringify({x,y}))
test('interpolate boundaries, skip duplicates and reject sensor gaps',()=>{
 const b=new BufferIMU()
 for(let t=0;t<=100;t+=10)b.push('g',t,[0,0,t/100])
 b.push('g',100,[1,1,1])
 near(log(integrate(b.interval(5,95))),[0,0,.045])
 assert.equal(b.g.length,11)
 b.push('g',200,zero());assert.equal(b.interval(90,200),null)
 assert.equal(b.interval(201,200),null)
})
test('recover rotational extrinsic and time shift with mixed axes',()=>{
 const b=new BufferIMU(),pairs=[],trim=[.02,-.05,.08]
 for(let t=0;t<3100;t+=10)b.push('g',t,[Math.sin(t/120),.8*Math.sin(t/67),.4*Math.cos(t/151)])
 for(let start=200;start<2600;start+=60){
  const v=log(integrate(b.interval(start-32,start+28,mounting(90,trim))))
  pairs.push({start,end:start+60,v})
 }
 const fit=calibrate(b,pairs,90)
 assert.equal(fit.offset,-32);near(fit.trim,trim,.001)
 assert.equal(calibrate(b,[],90),null)
})
test('static initialization, bias, covariance, ZUPT and outlier rejection',()=>{
 const f=new Filter()
 for(let i=0;i<100;i++){
  f.propagate([0,0,.003],[0,0,9.81],1/60)
  if(i%4===0)f.observe(null,null,.05,true)
 }
 assert.ok(f.gravity&&f.still);near(f.bg,[0,0,.003])
 assert.equal(f.correct(3,[100,0,0],.02),false)
 near(f.p,zero(),.001)
 f.P.forEach((row,i)=>row.forEach((v,j)=>assert.ok(Math.abs(v-f.P[j][i])<1e-8&&f.P[i][i]>0)))
})
test('pure yaw removed before solving lateral translation',()=>{
 const R=exp([0,.05,0]),points=[]
 for(let i=-4;i<=4;i++)for(let j=-3;j<=3;j++){
  const u=i/9,v=j/9,[x,y,z]=mv(exp([0,-.05,0]),[u,v,1])
  points.push({u,v,dx:x/z-u-.012,dy:y/z-v})
 }
 near(fit(points,R).d,[.012,0,0])
 assert.equal(fit([]),null)
})
const scene=Uint8Array.from({length:19200},(_,i)=>Math.floor(128+126*Math.sin(i*i)))
test('gyro seed extends patch search beyond five pixels',()=>{
 const r=exp([0,-.06,0]),out=new Uint8Array(19200)
 for(let i=0;i<19200;i++){
  const [x,y,z]=mv(r,[(i%160-80)/130,(Math.floor(i/160)-60)/130,1])
  out[i]=scene[Math.round(60+130*y/z)*160+Math.round(80+130*x/z)]||0
 }
 const f=fit(tracks(scene,out,K,r),r)
 assert.ok(f&&norm(f.d)<.004)
})
test('run isolation and reflected camera axes',()=>{
 const a={run:'test',segment:1,t:10,q:delta(zero())},b={...a,t:50,q:delta([.1,0,0])}
 near(log(prior(a,b)),[-.1,0,0])
 for(const change of [{run:'new'},{segment:2},{t:10000},{q:[0,0,0,0]}])assert.equal(prior(a,{...b,...change}),null)
 const image=scene.slice(0,72*72)
 assert.deepEqual(warp(image,K,identity),image)
})
test('robust graph decreases objective and fixes anchor',()=>{
 const pose=x=>({r:identity,t:[x,0,0],s:1})
 const poses=[pose(0),pose(.11),pose(.22)]
 const e=(a,b,x)=>({a,b,pose:pose(x),weight:1})
 const out=optimize(poses,[e(0,1,.11),e(1,2,.11),e(0,2,.2)],0)
 assert.ok(out.after<out.before);assert.deepEqual(out.poses[0],poses[0])
 assert.ok(out.poses[2].t[0]<.22)
})
test('preview replay is deterministic and validates samples',()=>{
 const file={format:'vio-preview-1',config:{K,depth:2,angle:0,trim:zero(),offset:0},frames:[],g:[],a:[]}
 for(let t=0;t<=600;t+=10){
  file.g.push({t,v:zero()});file.a.push({t,v:[0,0,9.81]})
  if(t%50===0)file.frames.push({t,g:file.g.length,a:file.a.length,image:Buffer.from(scene).toString('base64')})
 }
 const r=replay(file)
 assert.equal(r.fused,12);assert.ok(r.filter.gravity)
 assert.deepEqual(r.path,replay(file).path)
 assert.throws(()=>replay({...file,g:[]}))
 assert.throws(()=>replay({...file,frames:[file.frames[1],file.frames[0]]}))
})
test('gather keeps synchronized samples and accepts translated views with a gyro prior',()=>{
 const camera=[429.3,0,320.2,0,422.9,245.7,0,0,1],k=scaledIntrinsics(camera,224,168)
 const input=[0,.1,.2,.05].map((x,i)=>({
  ...render(x,0,[1,0],{width:224,height:168,K:k,texture:'noise'}),K:k,orientation:90,
  tracking:render(x,0,[1,0],{width:640,height:480,K:camera,texture:'noise'}).pixels,
  timestamp:i*500,imu:{t:i*500,run:'a',segment:0,q:[1,0,0,0],samples:{g:[{t:i*500,v:zero()}]}}
 }))
 const {frames}=loadSession(saveSession(input,{inputSha256:'test'}))
 assert.deepEqual(frames[1].imu,input[1].imu)
 const result=stitchFrames(frames)
 assert.equal(result.placed.length,4)
 assert.ok(result.results[1].diagnostics.imuRotationErrorRad<.03)
 assert.ok(result.graph.edges>=4&&result.graph.after<=result.graph.before)
 const baseline=stitchFrames(frames.slice(0,2),()=>{},null,true)
 assert.equal(baseline.placed.length,2);assert.equal(baseline.graph,null)
 assert.equal(baseline.results[1].diagnostics.imuRotationErrorRad,undefined)
})
test('non-neighbour revisit creates a verified loop and rejects a conflicting edge',async()=>{
 const {refine}=await import('../vio-graph.mjs')
 const pose=x=>({r:identity,t:[x,0,0],s:1})
 const match=x=>({pose:pose(x),ok:true,shift:0,diagnostics:{inlierRatio:.9,normalizedError:.01,reprojectionPx:.3}})
 const frames=[0,.03,.06,.02,.01].map(x=>({pose:pose(x),shift:0}))
 const results=frames.map((_,i)=>i?{reference:i-1}:{})
 const pairs=new Map([['0:1',match(.03)],['1:2',match(.03)],['2:3',match(-.04)],['3:4',match(-.01)],['0:3',match(.018)],['0:4',match(.85)]])
 const graph=refine(frames,[0,1,2,3,4],results,pairs,()=>null,()=>{})
 assert.equal(graph.loops,1);assert.equal(graph.edges,5)
 assert.ok(graph.after<graph.before)
})

test('foreign clock translation preserves intervals, common origin and arrival times',async()=>{
 const {sensorClock}=await import('../vio-lab.mjs')
 const config={},out=[],base=54682000
 const clock=sensorClock(config,(k,t,v,now)=>out.push({k,t,now}))
 for(let i=0;i<16;i++){
  const t=1000+i*17
  clock.read(i%2?'a':'g',base+t,zero(),t+2+i%4)
 }
 assert.equal(out.length,16)
 assert.equal(config.clock.shiftMs,base-2)
 for(let i=0;i<16;i++)assert.equal(out[i].t,1002+i*17)
 clock.read('g',base+50000,zero(),1300)
 assert.equal(config.clock.discontinuity,true)
 assert.equal(out.length,16)
})
test('legacy replay aligns only large consistent shifts and leaves original samples untouched',()=>{
 const file={format:'vio-preview-1',config:{K,depth:2,angle:0,trim:zero(),offset:0},frames:[],g:[],a:[]}
 for(let t=0;t<=600;t+=10){
  file.g.push({t:54682000+t,v:zero()});file.a.push({t:54682000+t,v:[0,0,9.81]})
  if(t%50===0)file.frames.push({t,g:file.g.length,a:file.a.length,image:Buffer.from(scene).toString('base64')})
 }
 const r=replay(file)
 assert.equal(r.legacyShiftMs,54682000)
 assert.equal(r.fused,12)
 assert.equal(file.g[0].t,54682000)
 file.config.clock={version:1}
 assert.equal(replay(file).fused,0)
})
