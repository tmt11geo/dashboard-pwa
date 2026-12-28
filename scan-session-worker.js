import {stitchFrames,buildRelief} from './scan-session-core.js?v=11';
let aligned=null;
self.onmessage=({data})=>{try{
 if(data.type==='stitch'){aligned=null;aligned=stitchFrames(data.frames,p=>self.postMessage({type:'progress',...p}),null,data.baseline);self.postMessage({type:'stitched',graph:aligned.graph,results:aligned.results,placed:aligned.placed.length,anchorRecovery:aligned.anchorRecovery});}
 if(data.type==='relief'){if(!aligned)throw Error('Stitch first');self.postMessage({type:'relief',scene:buildRelief(aligned)});}
}catch(e){self.postMessage({type:'error',message:e.message});}};
