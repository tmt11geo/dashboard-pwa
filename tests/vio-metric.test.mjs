import test from 'node:test'
import assert from 'node:assert/strict'
import {BufferIMU} from '../vio-sync.mjs'
import {gait,inertial,MetricSession} from '../vio-metric.mjs'
import {depthGrid,bindPhone} from '../vio-camera.mjs'
import {fit} from '../vio-track.mjs'
import {identity} from '../vio-math.mjs'

function signal(walk=false,turn=0){
 const b=new BufferIMU()
 for(let t=0;t<=4000;t+=20){
  b.push('g',t,[0,turn,0])
  b.push('a',t,[t<2000?.5:t===2000?0:-.5,9.81+(walk?.8*Math.sin(t*Math.PI/400):0),0])
 }
 return b
}
test('constant gravity cancels, known acceleration gives 2 m and outages invalidate integration',()=>{
 const b=signal()
 assert.ok(Math.abs(inertial(b,0,4000)-2)<.001)
 assert.equal(gait(b,0,4000),null)
 b.a=b.a.filter(x=>x.t<500||x.t>700)
 assert.equal(inertial(b,0,4000),null)
})
test('cadence, measured steps and rotating rejection',()=>{
 assert.deepEqual(gait(signal(true),0,4000,.6),{steps:5,distance:3})
 assert.equal(gait(signal(true,1),0,4000),null)
})
test('walking revises a completed leg and leaves its origin fixed',()=>{
 const tracker={buffer:signal(true),filter:{p:[3,0,0]}},m=new MetricSession(.6)
 const rows=Array.from({length:40},(_,i)=>({dt:.1,start:[1,0,0],point:{t:(i+1)*100,offset:0,fused:[1+(i+1)/20,0,0]},turn:0,flow:[1,0,0]}))
 m.stop(tracker,rows,4000)
 assert.ok(m.factor>1&&m.factor<1.5)
 assert.deepEqual(rows.at(-1).point.fused,tracker.filter.p)
 assert.equal(tracker.filter.p[0],1+2*m.factor)
})
test('relative inverse depth preserves translation for near and far features',()=>{
 const raw=new Float32Array(80).fill(2);raw.fill(1,0,30)
 const grid=depthGrid({width:10,height:8,rawDepth:raw.buffer})
 const points=grid.map((z,i)=>({u:(i%10-4.5)/10,v:(Math.floor(i/10)-3.5)/8,dx:-.02*z,dy:0}))
 assert.ok(Math.abs(fit(points,identity,grid,[160,0,80,0,120,60]).d[0]-.02)<1e-6)
 raw[0]=NaN
 assert.equal(depthGrid({width:10,height:8,rawDepth:raw.buffer}),null)
})
test('October calibration requires matching lens, focus, orientation and dimensions',async()=>{
 const settings={deviceId:'local',focusDistance:3.448276,zoom:1,focusMode:'manual',resizeMode:'none',facingMode:'environment'}
 const track={label:'camera 3, facing back',getSettings:()=>settings,applyConstraints:async()=>{}}
 const v={videoWidth:640,videoHeight:480,srcObject:{getVideoTracks:()=>[track]}}
 const cal=await bindPhone(v,()=>90)
 assert.ok(Math.abs(cal.intrinsics(160,120)[0]-107.33)<.01)
 await assert.rejects(bindPhone(v,()=>0))
 settings.zoom=2
 assert.throws(cal.verify)
})
