// Row-major matrices. Quaternions [w,x,y,z] map camera into initial camera space.
export const add=(a,b)=>a.map((v,i)=>v+b[i]), scale=(a,k)=>a.map(x=>x*k)
export const sub=(a,b)=>add(a,scale(b,-1)), norm=a=>Math.hypot(...a)
export const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0)
export const unit=a=>scale(a,1/(norm(a)||1)), zero=()=>[0,0,0]
export const transpose=a=>a.map((_,i)=>a[(i%3)*3+Math.floor(i/3)])
export const mv=(a,x)=>[0,3,6].map(i=>dot(a.slice(i,i+3),x))
export const mul=(a,b)=>[0,3,6].flatMap(i=>mv(transpose(b),a.slice(i,i+3)))
export const skew=([x,y,z])=>[0,-z,y,z,0,-x,-y,x,0]
export const identity=[1,0,0,0,1,0,0,0,1]
export function delta(v){
 const a=norm(v)
 return [Math.cos(a/2),...scale(v,a?Math.sin(a/2)/a:.5)]
}
export function product([a,b,c,d],[w,x,y,z]){
 return unit([a*w-b*x-c*y-d*z,a*x+b*w+c*z-d*y,a*y-b*z+c*w+d*x,a*z+b*y-c*x+d*w])
}
export function matrix([w,x,y,z]){
 return [1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),
  2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),
  2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]
}
export const exp=v=>matrix(delta(v))
export function log(r){
 const a=Math.acos(Math.max(-1,Math.min(1,(r[0]+r[4]+r[8]-1)/2)))
 if(a>Math.PI-1e-5){
  const i=[0,1,2].sort((i,j)=>r[4*j]-r[4*i])[0]
  return scale(unit(r.slice(i*3,i*3+3).map((v,j)=>v+Number(j===i))),a)
 }
 return scale([r[7]-r[5],r[2]-r[6],r[3]-r[1]],a<1e-7?.5:a/(2*Math.sin(a)))
}
export const finite3=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)
export function solve(A,b){
 const rows=A.map((r,i)=>[...r,b[i]])
 for(let i=0;i<b.length;i++){
  let k=i
  for(let j=i+1;j<b.length;j++)if(Math.abs(rows[j][i])>Math.abs(rows[k][i]))k=j
  ;[rows[i],rows[k]]=[rows[k],rows[i]]
  if(Math.abs(rows[i][i])<1e-10)return null
  rows[i]=scale(rows[i],1/rows[i][i])
  for(let j=0;j<b.length;j++)if(j!==i)rows[j]=sub(rows[j],scale(rows[i],rows[j][i]))
 }
 return rows.map(r=>r.at(-1))
}
