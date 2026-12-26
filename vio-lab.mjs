import {bindPhone,depthGrid,neural} from './vio-camera.mjs'
import {undistortionMap,remapRGBA} from './depth-calibration-core.js'
import {BufferIMU,calibrate,prior} from './vio-sync.mjs?v=5'
import {Tracker} from './vio-track.mjs?v=6'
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
  let length=0,horizontal=0,last=zero()
  for(const p of path){
   const v=p[key],d=sub(v,last);length+=norm(d);horizontal+=Math.hypot(d[0],d[2]);last=v
   ctx.lineTo(150+110*v[0]/radius,120-110*v[2]/radius)
  }
  ctx.stroke()
  $(key+'-info').textContent='XZ path '+horizontal.toFixed(2)+' m · XZ displacement '+Math.hypot(last[0],last[2]).toFixed(2)+' m · 3D path '+length.toFixed(2)+' m · end gap '+norm(last).toFixed(2)+' m · '+(length?(100*norm(last)/length).toFixed(1)+'%':'n/a')
 }
}
// Some Android sensor clocks have a different origin from performance.now().
// Learn one constant translation per shared hardware clock. Retain the original
// sample intervals. Minimum callback delay gives the closest observed bound.
export function sensorClock(config,emit){
 const pending=[]
 let shift=null,first=0
 config.clock={version:1,shiftMs:0}
 function flush(){
  if(!pending.length)return
  shift=Math.max(...pending.map(p=>p.t-p.now))
  config.clock.shiftMs=shift
  for(const p of pending)emit(p.key,p.t-shift,p.v,p.now)
  pending.length=0
 }
 function read(key,t,v,now){
  if(!Number.isFinite(t)||!finite3(v))return
  if(Math.abs(t-now)<5000){emit(key,t,v,now);return}
  if(shift!==null){
   if(Math.abs(t-shift-now)<1000)emit(key,t-shift,v,now)
   else config.clock.discontinuity=true
   return
  }
  if(!pending.length)first=now
  pending.push({key,t,v,now})
  if(pending.length>=12||now-first>=350)flush()
 }
 return {read,flush}
}

// Older exports lack callback timestamps. Estimate a coarse translation from
// the last delivered samples at each frame. Reject inconsistent origins.
export function legacyClock(file){
 if(file.config.clock)return 0
 const deltas=[]
 for(const f of file.frames){
  for(const k of ['g','a']){
   const p=file[k][f[k]-1]
   if(p&&Number.isFinite(f.t))deltas.push(p.t-f.t)
  }
 }
 if(deltas.length<10)return 0
 deltas.sort((a,b)=>a-b)
 const mid=deltas[Math.floor(deltas.length/2)]
 if(Math.abs(mid)<5000||deltas[Math.floor(.9*deltas.length)]-deltas[Math.floor(.1*deltas.length)]>250)return 0
 return mid
}

export function replay(file){
 const {config:c,frames,g,a}=file
 if(file.format!=='vio-preview-1'||!Array.isArray(c?.K)||c.K.length!==9||!c.K.every(Number.isFinite)||
  !(c.K[0]>0&&c.K[4]>0)||!finite3(c.trim)||![c.angle,c.depth,c.offset].every(Number.isFinite)||
  !(c.depth>=.2&&c.depth<=20&&Math.abs(c.offset)<=200)||!Array.isArray(frames)||!frames.length||frames.length>maxFrames)
  throw Error('Invalid VIO recording')
 const buffer=new BufferIMU(),tracker=new Tracker(c,buffer)
 for(const list of [g,a])if(!Array.isArray(list)||list.length>5000||list.some((p,i)=>!finite3(p.v)||norm(p.v)>1000||!Number.isFinite(p.t)||(i&&p.t<=list[i-1].t)))throw Error('Invalid IMU samples')
 const shift=legacyClock(file)
 tracker.legacyShiftMs=shift
 const aligned=p=>shift?{...p,t:p.t-shift}:p
 let gi=0,ai=0
 for(const f of frames){
  if(!Number.isFinite(f.t)||f.t<=(tracker.last?.t??-Infinity)||typeof f.image!=='string'||f.image.length!==25600||
    !Number.isInteger(f.g)||!Number.isInteger(f.a)||f.g<gi||f.a<ai||f.g>g.length||f.a>a.length)throw Error('Invalid preview frame')
  while(gi<f.g)buffer.g.push(aligned(g[gi++]))
  while(ai<f.a)buffer.a.push(aligned(a[ai++]))
  const image=Uint8Array.from(atob(f.image),c=>c.charCodeAt(0))
  if(image.length!==19200)throw Error('Invalid preview size')
  tracker.step({...f,image})
 }
 return tracker
}
export function createLab(){
 if(!$('enabled'))return {}
 let clock,video,token,raf,sensors=[],tracker,buffer,config,record,stamp,run,lastSaved,trim=zero(),active=false,own=false
 const status=t=>$('status').textContent=t
 let model,latest,modelState,pending
 function depth(data){
  if(!active||!config.neural||!data.rawDepth)return
  const t=data.capture?.timestamp,grid=depthGrid(data)
  const ref=pending?.t===t?pending:record.frames.find(f=>f.t===t)
  if(grid&&ref){latest={t,grid,image:ref.image};modelState='local depth'}
 }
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
  const F=tracker.filter,m=tracker.metric,leg=m.legs.filter(l=>l.d>.4).at(-1)
  const live=m.live?.walk
  const weights=leg?.weights?.map(w=>Math.round(w*100)).join(' / ')
  status('Gyro '+stats(buffer.g)+' rad/s\nAccel '+stats(buffer.a)+' m/s²\n'+
   (stamp?.source||(record?'Stopped':'Replay'))+' · '+tracker.fused+' fused · '+tracker.lost+' visual gaps · '+F.rejected+' gated · '+
   (tracker.valid?(F.gravity?'gravity set':'hold still for gravity'):'visual only')+
   (record?.full?' · recording full':'')+
   '\nDepth '+tracker.depth.toFixed(2)+' m · '+tracker.smoother.fits+' scale updates · offset '+tracker.offset.toFixed(1)+' ms · '+tracker.revisit.count+' revisits'+
   '\n'+(config.camera||'Estimated intrinsics')+' · '+(record?modelState:'replay')+' · '+tracker.maps+' depth pairs'+
   '\n'+(tracker.walking?(live?'Live estimate':'Walking')+' · '+(m.steps+(live?.steps||0))+' steps · '+(m.distance+(live?.distance||0)).toFixed(2)+' m estimated · '+(live?'preview':'last applied')+' scale ×'+(live?m.live.factor:m.factor).toFixed(2):'Walking correction off')+
   '\nLast leg · inertial '+(leg?.imu==null?'n/a':leg.imu.toFixed(2)+' m')+' · before step correction '+(leg?leg.d.toFixed(2)+' m':'n/a')+
   (leg?'\nMax IMU gap '+leg.gap.toFixed(0)+' ms · '+(weights?'VIO / steps / integration (%) '+weights:'no scale correction'):'')+
   '\nGravity '+(tracker.path.length?Math.round(100*tracker.path.filter(p=>p.gravity).length/tracker.path.length):0)+'% · accepted '+(tracker.path.length?Math.round(100*tracker.fused/Math.max(1,tracker.total||tracker.path.length)):0)+'%')
  const ready=['g','a'].every(k=>buffer[k].length>=10&&(!active||performance.now()-buffer[k].at(-1).t<500))
  const box=$('health')
  if(!box)return draw(tracker.metric.preview(tracker.path))
  const good=ready&&tracker.valid&&F.gravity&&tracker.path.slice(-5).some(p=>p.accepted)
  box.style.color=good?'#72efba':'#ffce87'
  box.textContent='VIO 4 · '+(active?(good?'IMU READY':ready?'WAIT · hold still with textured objects in view':'WAIT · IMU missing or starting'):ready?'Recording ended':'Incomplete IMU recording')+
   ' · Gyro '+buffer.g.length+' · Accel '+buffer.a.length+' · '+Object.values(config.sources||{}).join(' / ')+
   (!ready?' · Open directly in Chrome and check Site settings → Motion sensors. '+(config.issues||[]).join(' '):'')
  if(tracker.legacyShiftMs)box.textContent+=' · Estimated legacy clock correction'
  else if(config.clock?.shiftMs)box.textContent+=' · Clock aligned'
  draw(tracker.metric.preview(tracker.path))
 }
 function stop(){
  if(!active)return
  model?.stop();model=null;latest=null;pending=null
  clock?.flush()
  active=false
  if(token!=null)video.cancelVideoFrameCallback?.(token)
  cancelAnimationFrame(raf)
  for(const s of sensors)s.stop()
  sensors=[]
  if(own){video.srcObject?.getTracks().forEach(t=>t.stop());video.srcObject=null;video.hidden=true}
  own=false;stamp=null;token=raf=null
  $('save').disabled=!record.frames.length;$('fit').disabled=!tracker.pairs.length
  $('stop').disabled=true
  for(const id of ['start','open','enabled','offset','depth','phone','neural','step','walk'])$(id).disabled=false
  report()
 }
 function start(v,cal,standalone=false){
  stop()
  if(!standalone&&!$('enabled').checked)return
  const measured=standalone&&$('walk').checked&&$('step').value?Number($('step').value):0
  if(measured&&!(measured>=.2&&measured<=1.2))throw Error('Use a step length from 0.2 to 1.2 m or leave it blank.')
  video=v;active=true;own=standalone;run=crypto.randomUUID();lastSaved=null
  const crop=cal?.profile?.geometry?.crop||{x:0,y:0,width:v.videoWidth,height:v.videoHeight}
  const profile=cal?.profile
  const map=profile?undistortionMap(profile.cameraMatrix,profile.distortion,160,120):null
  config={algorithm:6,camera:profile?'Calibrated + rectified':'Estimated intrinsics',
   walking:standalone&&$('walk').checked!==false,stepLength:measured,neural:!!$('neural').checked,angle:0,screenAngle:angle(),trim,offset:Math.max(-200,Math.min(200,Number($('offset').value)||0)),
   depth:Math.min(20,Math.max(.2,Number($('depth').value)||2)),
   K:cal?.intrinsics(160,120)||[130,0,79.5,0,130*crop.width/crop.height*.75,59.5,0,0,1]}
  buffer=new BufferIMU();tracker=new Tracker(config,buffer)
  modelState=config.neural?(standalone?'loading model':'waiting for scan depth'):'neural depth off'
  if(config.neural&&standalone){
   try{model=neural(canvas,crop.width/crop.height,depth,s=>modelState=s)}
   catch{modelState='model unavailable'}
  }
  record={format:'vio-preview-1',config,g:[],a:[],frames:[]}
  for(const id of ['start','open','enabled','offset','depth','phone','neural','step','walk','save','fit'])$(id).disabled=true
  $('stop').disabled=false
  config.sources={};config.issues=[]
  const policy=document.permissionsPolicy||document.featurePolicy
  for(const feature of ['accelerometer','gyroscope']){
   if(policy?.allowsFeature?.(feature)===false)config.issues.push(feature+' blocked by page policy.')
  }
  clock=sensorClock(config,(key,t,v,received)=>{
   const list=buffer[key],prev=list.at(-1)
   buffer.push(key,t,v)
   if(list.at(-1)===prev)return
   list.at(-1).received=received
   if(!record.full){
    if(record[key].length>=5000)record.full=true
    else record[key].push(list.at(-1))
   }
  })
  function accept(key,t,v,source){
   if(!active||!finite3(v)||!Number.isFinite(t))return
   if(config.sources[key]&&config.sources[key]!==source)return
   config.sources[key]=source
   clock.read(key,t,v,performance.now())
  }
  for(const [key,Type] of [['g',globalThis.Gyroscope],['a',globalThis.Accelerometer]]){
   try{
    if(!Type){config.issues.push(key+' API missing.');continue}
    const s=new Type({frequency:60,referenceFrame:'screen'})
    s.onreading=()=>{
     if(sensors.includes(s))accept(key,s.timestamp,[s.x,s.y,s.z],'Generic Sensor')
    }
    s.onerror=e=>config.issues.push(key+' '+(e.error?.name||'unavailable'))
    sensors.push(s);s.start()
   }catch(e){config.issues.push(key+' '+e.name)}
  }
  const began=performance.now()
  function motion(e){
   if(!active||performance.now()-began<800||config.screenAngle!==0)return
   const r=e.rotationRate,a=e.accelerationIncludingGravity
   if(r&&finite3([r.beta,r.gamma,r.alpha]))accept('g',e.timeStamp,[r.beta,r.gamma,r.alpha].map(x=>x*Math.PI/180),'DeviceMotion')
   if(a)accept('a',e.timeStamp,[a.x,a.y,a.z],'DeviceMotion')
  }
  addEventListener('devicemotion',motion)
  sensors.push({stop:()=>removeEventListener('devicemotion',motion)})
  report()
  let last=-Infinity,shown=-Infinity
  const queue=[]
  function consume(now){
   while(queue.length){
    const head=queue[0]
    // A positive clock offset may require sensor samples from a later callback.
    const waiting=['g','a'].some(k=>config.sources[k]&&head.t+tracker.offset>(buffer[k].at(-1)?.t??-Infinity))
    if(waiting&&now-head.now<Math.max(0,tracker.offset)+75&&queue.length<7)break
    const {image,...next}=queue.shift()
    if(stamp?.crop)pool.push(stamp.crop)
    stamp=next
    const f={t:stamp.t,received:stamp.now,image,g:record.g.length,a:record.a.length,source:stamp.source}
    if(latest&&f.t>=latest.t&&f.t-latest.t<650){
     let change=0
     for(let i=0;i<image.length;i+=37)change+=Math.abs(image[i]-latest.image[i])
     if(change*37/image.length<24)f.grid=latest.grid
    }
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
   const capture=meta?.captureTime
   const usable=Number.isFinite(capture)&&Math.abs(capture-now)<5000
   const t=usable?capture:(meta?.presentationTime??now)
   if(t-last<43||v.readyState<2)return
   last=t
   try{cal?.verify?.()}catch(e){stop();status(e.message);return}
   const held=standalone?null:getCrop()
   if(!standalone){
    // Retain the same crop for neural inference, even between video callbacks.
    held.getContext('2d').drawImage(v,crop.x,crop.y,crop.width,crop.height,0,0,640,480)
    ctx.drawImage(held,0,0,160,120)
   }else ctx.drawImage(v,crop.x,crop.y,crop.width,crop.height,0,0,160,120)
   const raw=ctx.getImageData(0,0,160,120).data,image=new Uint8Array(19200)
   const pixels=map?remapRGBA(raw,map,160,120):raw
   if(model&&map)ctx.putImageData(new ImageData(pixels,160,120),0,0)
   if(model?.push(t))pending={t,image}
   for(let i=0;i<image.length;i++)image[i]=(pixels[4*i]+2*pixels[4*i+1]+pixels[4*i+2])/4
   queue.push({t,now,image,crop:held,source:usable?'capture':meta?'presentation':'animation estimate'})
   consume(now)
  }
  function schedule(){
   if(v.requestVideoFrameCallback)token=v.requestVideoFrameCallback(loop)
   else raf=requestAnimationFrame(loop)
  }
  schedule()
 }
 function snapshot(save=false){
  if(!active||own||!stamp||performance.now()-stamp.now>190+Math.max(0,tracker.offset)||!tracker.valid)return null
  const F=tracker.filter,t=tracker.lastSampleTime??stamp.t+config.offset
  const data={run,t,lagMs:t-stamp.t,estimatedDepth:tracker.depth,segment:tracker.segment,q:tracker.gyroQ.slice(),fusedQ:F.q.slice(),bg:F.bg.slice(),ba:F.ba.slice(),p:F.p.slice(),v:F.v.slice(),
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
  if(typeof globalThis.DeviceMotionEvent?.requestPermission==='function'){
   try{await DeviceMotionEvent.requestPermission()}catch{}
  }
  const id=++ticket,v=$('video')
  $('start').disabled=true
  try{
   const phone=$('phone').checked
   if(phone&&angle()!==90)throw Error('Rotate to landscape 90° for the October profile.')
   const stream=await navigator.mediaDevices.getUserMedia({video:{...(phone?{frameRate:{ideal:15},resizeMode:{ideal:'none'}}:{}),facingMode:{ideal:'environment'},width:{ideal:640},height:{ideal:480}},audio:false})
   if(id!==ticket||active||document.hidden){stream.getTracks().forEach(t=>t.stop());return}
   v.srcObject=stream;v.hidden=false;await v.play()
   if(id!==ticket||active||document.hidden){stream.getTracks().forEach(t=>t.stop());return}
   const cal=phone?await bindPhone(v,angle):null
   if(id!==ticket||active||document.hidden){stream.getTracks().forEach(t=>t.stop());return}
   start(v,cal,true)
  }catch(e){v.srcObject?.getTracks().forEach(t=>t.stop());v.srcObject=null;status(e.name==='NotAllowedError'?'Camera access denied. Open this page directly in Chrome. Check Android Settings → Apps → Chrome → Permissions → Camera and Chrome → Site settings → Camera. Allow this site, then try again.':e.name+' · '+e.message)}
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
  const link=document.createElement('a');link.download='vio-v6-'+new Date().toISOString().replaceAll(':','-')+'.json'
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
 return {start,stop,depth,snapshot,time:()=>active&&!own&&stamp&&performance.now()-stamp.now<190+Math.max(0,tracker.offset)?stamp:null}
}
