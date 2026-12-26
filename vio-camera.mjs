import {checkCamera,scaledIntrinsics} from './depth-calibration-core.js'
import {frameSize} from './depth-core.js'

// tools/depth-calibration/evidence/phone-2026-10-24.json
const cameraMatrix=[429.31944882438154,0,320.1919101134741,0,422.8879727608977,245.67702154450907,0,0,1]
const distortion=[0.023344539489924536,-0.08694183611213263,-0.0020829463976729553,-0.00024166942078509158,0]
const geometry={sourceWidth:640,sourceHeight:480,screenAngle:90,zoom:1,
 focusMode:'manual',focusDistance:3.4482760429382324,resizeMode:'none',facingMode:'environment'}
export async function bindPhone(video,angle){
 const track=video.srcObject.getVideoTracks()[0]
 if(track.label!=='camera 3, facing back')throw Error('October profile requires camera 3, facing back. Select automatic for other cameras.')
 const cap=track.getCapabilities?.()||{},advanced={focusMode:'manual'}
 for(const key of ['focusDistance','zoom']){
  if(cap[key]?.min<=geometry[key]&&geometry[key]<=cap[key].max)advanced[key]=geometry[key]
 }
 await track.applyConstraints({advanced:[advanced]})
 function verify(){
  const s=track.getSettings()
  // Device IDs differ across origins. The user selects the phone explicitly.
  checkCamera({...geometry,deviceId:s.deviceId},s,video.videoWidth,video.videoHeight,angle())
 }
 verify()
 return {verify,profile:{cameraMatrix,distortion,geometry},intrinsics:(w,h)=>scaledIntrinsics(cameraMatrix,w,h)}
}

export function depthGrid({width:w,height:h,rawDepth}){
 if(!rawDepth||w<10||h<8||rawDepth.byteLength!==4*w*h)return null
 const data=new Float32Array(rawDepth),cells=[]
 for(let j=0;j<8;j++)for(let i=0;i<10;i++){
  let sum=0,n=0
  for(let y=Math.floor(j*h/8);y<Math.floor((j+1)*h/8);y++)
   for(let x=Math.floor(i*w/10);x<Math.floor((i+1)*w/10);x++){
    const z=data[y*w+x]
    if(!(z>0&&Number.isFinite(z)))return null
    sum+=z;n++
   }
  cells.push(sum/n)
 }
 const center=cells.slice().sort((a,b)=>a-b)[40]
 return cells.map(v=>Math.max(.5,Math.min(1.8,Math.round(v/center*100)/100)))
}

// One outstanding request. No model or runtime download until explicitly enabled.
export function neural(source,aspect,receive,state){
 const canvas=document.createElement('canvas'),size=frameSize(aspect,1,224)
 Object.assign(canvas,size)
 const ctx=canvas.getContext('2d',{willReadFrequently:true})
 const worker=new Worker(new URL('./depth-worker.js?v=5',import.meta.url),{type:'module'})
 let ready=false,last=-Infinity
 function fail(){ready=false;worker.terminate();state('model unavailable')}
 worker.onerror=fail
 worker.onmessage=({data})=>{
  if(data.type==='error')fail()
  if(data.type==='ready'){ready=true;state('ready')}
  if(data.type==='depth'){ready=true;receive({...data,rawDepth:data.depth,capture:{timestamp:data.id}})}
 }
 worker.postMessage({type:'init',backend:'auto'})
 return {stop:()=>worker.terminate(),push(t){
  if(!ready||t-last<800)return
  ready=false;last=t
  try{
   ctx.drawImage(source,0,0,size.width,size.height)
   const pixels=ctx.getImageData(0,0,size.width,size.height).data.buffer
   worker.postMessage({type:'frame',vio:true,id:t,...size,pixels},[pixels])
   return true
  }catch{fail()}
 }}
}
