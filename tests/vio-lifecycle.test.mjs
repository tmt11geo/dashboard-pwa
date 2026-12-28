import test from 'node:test'
import assert from 'node:assert/strict'
import {createLab} from '../vio-lab.mjs'
import {readFileSync} from 'node:fs'

test('both experimental pages expose all controls',()=>{
 for(const page of ['scan.html','depth-experimental.html']){
  const html=readFileSync(page,'utf8')
  for(const name of ['enabled','start','stop','video','status','depth','offset','open','save','fit','visual','fused','visual-info','fused-info'])
   assert.equal(html.split('id="vio-'+name+'"').length,2)
 }
})
test('mocked camera and screen-frame sensors synchronize, stop and fall back',()=>{
 const nodes={},listeners={},sensors=[]
 globalThis.screen={orientation:{angle:90}}
 globalThis.cancelAnimationFrame=()=>{}
 globalThis.addEventListener=()=>{};globalThis.removeEventListener=()=>{}
 globalThis.document={
  getElementById:id=>nodes[id]??={style:{}},
  addEventListener:(event,fn)=>listeners[event]=fn,
  createElement:()=>({getContext:()=>({
   drawImage(){},getImageData(){return {data:new Uint8Array(160*120*4)}}
  })})
 }
 for(const name of ['visual','fused'])nodes['vio-'+name]={getContext:()=>({
  beginPath(){},moveTo(){},lineTo(){},stroke(){},clearRect(){},fillRect(){}
 })}
 globalThis.Accelerometer=globalThis.Gyroscope=class{
  constructor(options){this.options=options;sensors.push(this)}
  start(){} stop(){this.stopped=true}
 }
 const v={videoWidth:640,videoHeight:480,readyState:3,requestVideoFrameCallback(fn){this.callback=fn;return 9},cancelVideoFrameCallback(id){assert.equal(id,9);this.callback=null}}
 const lab=createLab()
 lab.start(v);assert.equal(v.callback,undefined)
 nodes['vio-enabled'].checked=true
 lab.start(v);assert.equal(sensors.length,2)
 assert.equal(sensors[0].options.referenceFrame,'screen')
 const now=performance.now()
 for(let i=0;i<=6;i++){
  sensors.forEach((s,j)=>{Object.assign(s,{timestamp:now+i*10,x:0,y:j*9.81,z:0});s.onreading()})
  if(i%6===0)v.callback(performance.now(),{captureTime:now+i*10})
 }
 const pose=lab.snapshot(true)
 assert.equal(pose.source,'capture');assert.equal(pose.samples.g.length,7)
 assert.equal(pose.covariance.length,15);assert.equal(lab.time().crop.width,640)
 document.hidden=true;listeners.visibilitychange()
 assert.ok(sensors.every(s=>s.stopped));assert.equal(v.callback,null);assert.equal(lab.snapshot(),null)
 document.hidden=false;globalThis.Accelerometer=globalThis.Gyroscope=undefined
 lab.start(v);v.callback(performance.now(),{presentationTime:now})
 v.callback(performance.now(),{presentationTime:now+50})
 assert.equal(lab.snapshot(),null);assert.equal(lab.time().source,'presentation')
 lab.stop()
})
