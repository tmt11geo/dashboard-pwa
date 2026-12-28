import test from 'node:test'
import assert from 'node:assert/strict'
import {BufferIMU,integrate} from '../vio-sync.mjs'
import {smoothLeg,matchView,LagEstimator,recoverTracks} from '../vio-refine.mjs'
import {identity,exp,log,norm,zero} from '../vio-math.mjs'
import {Tracker} from '../vio-track.mjs'
const K=[130,0,80,0,115,60,0,0,1]
test('interpolate a short, consistent gap only when requested',()=>{
 const b=new BufferIMU()
 b.push('g',0,[0,.1,0]);b.push('g',110,[0,.1,0])
 assert.equal(b.interval(0,110),null)
 const r=integrate(b.interval(0,110,identity,true))
 assert.ok(Math.abs(log(r)[1]-.011)<1e-8)
 b.push('g',220,[0,3,0])
 assert.equal(b.interval(110,220,identity,true),null)
 b.push('g',400,[0,3,0])
 assert.equal(b.interval(220,400,identity,true),null)
})
test('rest-to-rest scale fit uses motion, rejects unobservable and conflicting data',()=>{
 const rows=Array.from({length:60},(_,i)=>{
  const v=t=>Math.sin(t*Math.PI/60)
  return {dt:.05,dv:[v(i+1)-v(i)+.004,0,0],turn:0,flow:[(v(i+1)+v(i))/6,0,0]}
 })
 assert.ok(Math.abs(smoothLeg(rows).depth-3)<1e-6)
 for(const flow of [null,[0,0,0],[0,1,0]])assert.equal(smoothLeg(rows.map(r=>({...r,flow}))),null)
 assert.equal(smoothLeg(rows.map(r=>({...r,dv:null}))),null)
})
test('revisit requires dispersed consistent tracks and measures nonzero displacement',()=>{
 const points=[]
 for(let i=-5;i<=5;i++)for(let j=-4;j<=4;j++){
  const u=i/12,v=j/10
  points.push({u,v,dx:-.02+u*.04,dy:.01+v*.04})
 }
 assert.ok(norm(matchView(points,K).map((x,i)=>x-[.02,-.01,.04][i]))<1e-6)
 assert.equal(matchView(points.filter(p=>p.u>0),K),null)
 assert.equal(matchView(points.map(p=>({...p,dx:.25})),K),null)
})
test('wide patch recovery rejects flat images and follows sub-frame turns',()=>{
 const pixels=new Uint8Array(19200)
 assert.equal(recoverTracks(pixels,pixels,K,identity).length,0)
 let seed=5
 for(let i=0;i<pixels.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;pixels[i]=seed>>>24}
 const shifted=new Uint8Array(19200)
 shifted.set(pixels.subarray(0,-8),8)
 const points=recoverTracks(pixels,shifted,K,exp([0,-.01,0]))
 assert.ok(points.filter(p=>Math.abs(p.dx*130-8)<.5).length>80)
})
test('timestamp correction tracks delayed rotations but stays fixed without excitation',()=>{
 const buffer=new BufferIMU(),lag=new LagEstimator(0)
 for(let t=0;t<6000;t+=10)buffer.push('g',t,[0,Math.sin(.026*t)*1.6,0])
 let offset=0
 for(let from=100;from<5600;from+=60){
  const dy=log(integrate(buffer.interval(from-32,from+28)))[1]
  offset=lag.push(buffer,identity,from,from+60,Array(30).fill({u:0,v:0,dx:-dy,dy:0}),offset)
 }
 assert.ok(offset<=-20&&offset>=-36)
 const quiet=new LagEstimator(0),b=new BufferIMU()
 for(let t=0;t<3000;t+=20)b.push('g',t,zero())
 for(let t=100;t<2600;t+=60)assert.equal(quiet.push(b,identity,t,t+60,Array(20).fill({u:0,v:0,dx:0,dy:0}),0),0)
})
test('camera and IMU outage eventually invalidate gravity',()=>{
 const b=new BufferIMU(),r=new Tracker({K,angle:0,trim:zero(),offset:0,depth:2},b)
 const step=t=>r.step({t,image:new Uint8Array(19200)})
 for(let t=0;t<=600;t+=10){
  b.push('a',t,[0,9.81,0]);b.push('g',t,zero())
  if(t%50===0)step(t)
 }
 assert.ok(r.filter.gravity)
 step(700);assert.ok(r.filter.gravity)
 step(1000);assert.equal(r.filter.gravity,null)
})
