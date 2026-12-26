import {BufferIMU,calibrate,prior} from './vio-sync.mjs'
import {Tracker} from './vio-track.mjs'
import {finite3,norm,sub,zero} from './vio-math.mjs'

const $=id=>document.getElementById('vio-'+id)
const angle=()=>screen.orientation?.angle||0
const maxFrames=900
function stats(list){
 const a=list.slice(-60)
 if(a.length<3)return 'waiting'
 const mean=(a.at(-1).t-a[0].t)/(a.length-1)
 const jitter=Math.sqrt(a.slice(1).reduce((s,x,i)=>s+(x.t-a[i].t-mean)**2,0)/(a.length-1))
 const avg=a[0].v.map((_,j)=>a.reduce((s,x)=>s+x.v[j],0)/a.length)
 const rms=Math.sqrt(a.reduce((s,x)=>s+norm(sub(x.v,avg))**2,0)/a.length)
 return (1000/mean).toFixed(1)+' Hz · jitter '+jitter.toFixed(1)+' ms · RMS '+rms.toFixed(3)
}
function draw(path){
 const radius=Math.max(.15,...path.flatMap(p=>[norm(p.visual),norm(p.fused)]))
 for(const key of ['visual','fused']){
  const canvas=$(key),ctx=canvas.getContext('2d')
  ctx.clearRect(0,0,300,240);ctx.fillStyle='#ffcb70';ctx.fillRect(147,117,6,6)
  ctx.strokeStyle=key==='visual'?'#86bfff':'#67edb1';ctx.lineWidth=2;ctx.beginPath()
  ctx.moveTo(150,120)
  let length=0,last=zero()
  for(const p of path){
   const v=p[key];length+=norm(sub(v,last));last=v
   ctx.lineTo(150+110*v[0]/radius,120-110*v[2]/radius)
  }
  ctx.stroke()
  $(key+'-info').textContent='Path '+length.toFixed(2)+' · end gap '+norm(last).toFixed(2)+' · '+(length?(100*norm(last)/length).toFixed(1)+'%':'n/a')
 }
}
export function replay(file){
 const {config:c,frames,g,a}=file
 if(file.format!=='vio-preview-1'||!Array.isArray(c?.K)||c.K.length!==9||!c.K.every(Number.isFinite)||
  !(c.K[0]>0&&c.K[4]>0)||!finite3(c.trim)||![c.angle,c.depth,c.offset].every(Number.isFinite)||
  !(c.depth>=.2&&c.depth<=20&&Math.abs(c.offset)<=200)||!Array.isArray(frames)||!frames.length||frames.length>maxFrames)
  throw Error('Invalid VIO recording')
 const buffer=new BufferIMU(),tracker=new Tracker(c,buffer)
 for(const list of [g,a])if(!Array.isArray(list)||list.length>5000||list.some((p,i)=>!finite3(p.v)||norm(p.v)>1000||!Number.isFinite(p.t)||(i&&p.t<=list[i-1].t)))throw Error('Invalid IMU samples')
 let gi=0,ai=0
 for(const f of frames){
  if(!Number.isFinite(f.t)||f.t<=(tracker.last?.t??-Infinity)||typeof f.image!=='string'||f.image.length!==25600||
    !Number.isInteger(f.g)||!Number.isInteger(f.a)||f.g<gi||f.a<ai||f.g>g.length||f.a>a.length)throw Error('Invalid preview frame')
  while(gi<f.g)buffer.g.push(g[gi++])
  while(ai<f.a)buffer.a.push(a[ai++])
  const image=Uint8Array.from(atob(f.image),c=>c.charCodeAt(0))
  if(image.length!==19200)throw Error('Invalid preview size')
  tracker.step({...f,image})
 }
 return tracker
}
export function createLab(){
 if(!$('enabled'))return {}
 let video,token,raf,sensors=[],tracker,buffer,config,record,stamp,run,lastSaved,trim=zero(),active=false,own=false
 const status=t=>$('status').textContent=t
 const pool=[]
 function getCrop(){
  if(pool.length)return pool.pop()
  const crop=document.createElement('canvas')
  crop.width=640;crop.height=480
  return crop
 }
 const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true})
 canvas.width=160;canvas.height=120
 function report(){
  const F=tracker.filter
  status('Gyro '+stats(buffer.g)+' rad/s\nAccel '+stats(buffer.a)+' m/s²\n'+
   (stamp?.source||(record?'Stopped':'Replay'))+' · '+tracker.fused+' fused · '+tracker.lost+' visual gaps · '+F.rejected+' gated · '+
   (tracker.valid?(F.gravity?'gravity set':'hold still for gravity'):'visual only')+
   (record?.full?' · recording full':''))
  draw(tracker.path)
 }
 function stop(){
  if(!active)return
  active=false
  if(token!=null)video.cancelVideoFrameCallback?.(token)
  cancelAnimationFrame(raf)
  for(const s of sensors)s.stop()
  sensors=[]
  if(own){video.srcObject?.getTracks().forEach(t=>t.stop());video.srcObject=null;video.hidden=true}
  own=false;stamp=null;token=raf=null
  $('save').disabled=!record.frames.length;$('fit').disabled=!tracker.pairs.length
  $('stop').disabled=true
  for(const id of ['start','open','enabled','offset','depth'])$(id).disabled=false
  report()
 }
 function start(v,cal,standalone=false){
  stop()
  if(!standalone&&!$('enabled').checked)return
  video=v;active=true;own=standalone;run=crypto.randomUUID();lastSaved=null
  const crop=cal?.profile?.geometry?.crop||{x:0,y:0,width:v.videoWidth,height:v.videoHeight}
  config={angle:0,screenAngle:angle(),trim,offset:Math.max(-200,Math.min(200,Number($('offset').value)||0)),
   depth:Math.min(20,Math.max(.2,Number($('depth').value)||2)),
   K:cal?.intrinsics(160,120)||[130,0,79.5,0,130*crop.width/crop.height*.75,59.5,0,0,1]}
  buffer=new BufferIMU();tracker=new Tracker(config,buffer)
  record={format:'vio-preview-1',config,g:[],a:[],frames:[]}
  for(const id of ['start','open','enabled','offset','depth','save','fit'])$(id).disabled=true
  $('stop').disabled=false
  for(const [key,Type] of [['g',globalThis.Gyroscope],['a',globalThis.Accelerometer]]){
   try{
    const s=new Type({frequency:60,referenceFrame:'screen'})
    s.onreading=()=>{
     if(!active||!sensors.includes(s))return
     const list=buffer[key],prev=list.at(-1)
     buffer.push(key,s.timestamp,[s.x,s.y,s.z])
     if(list.at(-1)!==prev&&!record.full){
      if(record[key].length>=5000)record.full=true
      else record[key].push(list.at(-1))
     }
    }
    s.onerror=()=>status('Sensor unavailable. Continuing with available measurements.')
    sensors.push(s);s.start()
   }catch{status('Sensor unavailable. Visual fallback enabled.')}
  }
  let last=-Infinity,shown=-Infinity
  const queue=[]
  function consume(now){
   while(queue.length){
    const head=queue[0]
    // A positive clock offset may require sensor samples from a later callback.
    if(config.offset>0&&head.t+config.offset>(buffer.g.at(-1)?.t??-Infinity)&&
       now-head.now<config.offset+40&&queue.length<7)break
    const {image,...next}=queue.shift()
    if(stamp?.crop)pool.push(stamp.crop)
    stamp=next
    const f={t:stamp.t,image,g:record.g.length,a:record.a.length,source:stamp.source}
    tracker.step(f)
    if(!record.full)record.frames.push(f)
    if(record.frames.length>=maxFrames)record.full=true
    if(now-shown>300){shown=now;report()}
   }
  }
  function loop(now,meta){
   if(!active||v!==video)return
   if(config.screenAngle!==angle()){stop();status('Orientation changed. Restart the lab.');return}
   schedule()
   consume(now)
   const t=meta?.captureTime??meta?.presentationTime??now
   if(t-last<43||v.readyState<2)return
   last=t
   const held=standalone?null:getCrop()
   if(!standalone){
    // Retain the same crop for neural inference, even between video callbacks.
    held.getContext('2d').drawImage(v,crop.x,crop.y,crop.width,crop.height,0,0,640,480)
    ctx.drawImage(held,0,0,160,120)
   }else ctx.drawImage(v,crop.x,crop.y,crop.width,crop.height,0,0,160,120)
   const pixels=ctx.getImageData(0,0,160,120).data,image=new Uint8Array(19200)
   for(let i=0;i<image.length;i++)image[i]=(pixels[4*i]+2*pixels[4*i+1]+pixels[4*i+2])/4
   queue.push({t,now,image,crop:held,source:meta?.captureTime!=null?'capture':meta?'presentation':'animation estimate'})
   consume(now)
  }
  function schedule(){
   if(v.requestVideoFrameCallback)token=v.requestVideoFrameCallback(loop)
   else raf=requestAnimationFrame(loop)
  }
  schedule()
 }
 function snapshot(save=false){
  if(!active||own||!stamp||performance.now()-stamp.now>110+Math.max(0,config.offset)||!tracker.valid)return null
  const F=tracker.filter,t=stamp.t+config.offset
  const data={run,t,segment:tracker.segment,q:tracker.gyroQ.slice(),fusedQ:F.q.slice(),bg:F.bg.slice(),ba:F.ba.slice(),p:F.p.slice(),v:F.v.slice(),
   covariance:F.P.map((r,i)=>r[i]),source:stamp.source,config}
  if(save){
   const from=lastSaved?.t??t-1000
   data.samples=Object.fromEntries(['g','a'].map(k=>[k,buffer[k].filter(p=>p.t>=from-30&&p.t<=t+30)]))
   data.dR=lastSaved?prior(lastSaved,data):null
   data.dp=lastSaved?sub(data.p,lastSaved.p):zero();data.dv=lastSaved?sub(data.v,lastSaved.v):zero()
   lastSaved=data
  }
  return data
 }
 let ticket=0
 $('start').onclick=async()=>{
  const id=++ticket,v=$('video')
  $('start').disabled=true
  try{
   const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:640},height:{ideal:480}},audio:false})
   if(id!==ticket||active||document.hidden){stream.getTracks().forEach(t=>t.stop());return}
   v.srcObject=stream;v.hidden=false;await v.play()
   if(id!==ticket||active||document.hidden){stream.getTracks().forEach(t=>t.stop());return}
   start(v,null,true)
  }catch(e){v.srcObject?.getTracks().forEach(t=>t.stop());v.srcObject=null;status(e.message)}
  finally{if(!active)$('start').disabled=false}
 }
 $('stop').onclick=stop
 addEventListener('pagehide',()=>{ticket++;stop()})
 document.addEventListener('visibilitychange',()=>{if(document.hidden){ticket++;stop()}})
 $('fit').onclick=()=>{
  const fit=calibrate(buffer,tracker.pairs,config.angle)
  if(!fit){status('Calibration inconclusive. Use varied rotations about several axes with no translation.');return}
  trim=fit.trim;$('offset').value=fit.offset
  status('Next run · offset '+fit.offset+' ms · trim '+trim.map(x=>(x*180/Math.PI).toFixed(2)).join(', ')+'° · RMS '+fit.err.toFixed(4)+' rad')
 }
 $('save').onclick=()=>{
  const data={...record,frames:record.frames.map(f=>({...f,image:btoa(String.fromCharCode(...f.image))}))}
  const link=document.createElement('a');link.download='vio-preview.json'
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}))
  link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000)
 }
 $('open').onchange=async e=>{
  const file=e.target.files[0];e.target.value=''
  if(!file||active)return
  try{
   if(file.size>30000000)throw Error('Recording exceeds 30 MB')
   const data=JSON.parse(await file.text())
   if(active)return
   const result=replay(data)
   tracker=result;buffer=result.buffer;config=data.config;record=null
   $('save').disabled=true;$('fit').disabled=false;report()
  }catch(error){status(error.message)}
 }
 return {start,stop,snapshot,time:()=>active&&!own&&stamp&&performance.now()-stamp.now<110+Math.max(0,config.offset)?stamp:null}
}
