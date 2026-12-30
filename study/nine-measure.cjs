const fs=require('node:fs')
// UIKit gives row rectangles including the insets. SwiftUI-only elements
// in the reference have painted bounds. Measure those on the 3x capture.
module.exports=async function(p,name,dir,apple){
 const frames=JSON.parse(fs.readFileSync(apple+'/'+name+'.json')).frames
 const png=fs.readFileSync(dir+'/'+name+'3.png').toString('base64')
 const result=await p.evaluate(async ({name,frames,png})=>{
   const image=new Image()
   image.src='data:image/png;base64,'+png
   await image.decode()
   const canvas=document.createElement('canvas')
   canvas.width=image.width;canvas.height=image.height
   const c=canvas.getContext('2d',{willReadFrequently:true})
   c.drawImage(image,0,0)
   function painted(box,role){
     const pad=role==='chart'?8:0
     const x=Math.floor((box.x-pad)*3),y=Math.floor((box.y-pad)*3),w=Math.ceil((box.width+pad*2)*3),h=Math.ceil((box.height+pad*2)*3)
     const data=c.getImageData(x,y,w,h).data
     let l=w,t=h,r=-1,b=-1
     for(let j=0;j<h;j++)for(let i=0;i<w;i++){
       const index=(j*w+i)*4,red=data[index],green=data[index+1],blue=data[index+2]
       const ink=role==='row'?blue>=252:role==='bar'?blue-red>65:role==='progress'?red<253&&blue<250:role==='button'?red<244:Math.min(red,green,blue)<218
       if(ink){l=Math.min(i,l);t=Math.min(j,t);r=Math.max(i,r);b=Math.max(j,b)}
     }
     return r<0?null:[(x+l)/3,(y+t)/3,(r-l+1)/3,(b-t+1)/3]
   }
   const all=s=>[...document.querySelectorAll(s)].filter(e=>e.getClientRects().length&&e.checkVisibility({opacityProperty:true,visibilityProperty:true}))
   const first=s=>all(s)[0]
   const nav='main.navigation-stack>.toolbar-item '
   const rows=all('.section-row'),headers=all('.section-heading'),segments=all('.segment-item'),bars=all('[data-chart-mark=bar] rect')
   let row,header,segment=0,index=0,section=0,scope
   const key=s=>s.replace(/\s+/g,' ').trim()
   const leaf=(label,inside)=>all('span').find(e=>(!inside||inside.contains(e))&&!e.children.length&&key(e.textContent)===key(label))
   return frames.map(({label,role,frame,measurement})=>{
     let el
     if(role==='title')el=first('#phone-header h1')
     if(role==='row')scope=row=name==='sketch'?first('textarea[placeholder="Add a question"]')?.closest('.backdrop-layer'):rows[index++]
     if(role==='row')el=row
     if(role==='header')scope=el=header=name==='sketch'?leaf(label):headers[section++]
     if(role==='picker')el=row.querySelector('.segmented-picker')
     if(role==='segment')el=segments[segment++]
     if(role==='switch')el=row.querySelector('input.check-input')
     if(role==='text')el=leaf(label,scope)
     if(role==='image')el=first('.picture-view')
     if(role==='button')el=label==='Back'?first('#phone-header button'):label==='Refresh'?first(nav+'button'):leaf(label,row)?.closest('button')
     if(role==='chart')el=first('.chart-svg')
     if(role==='bar')el=bars[frames.filter(f=>f.role==='bar').map(f=>f.label).sort().indexOf(label)]
     if(role==='progress')el=all('.overlay-layer').find(e=>e.getBoundingClientRect().height===4)
     if(role==='copy area')el=row.querySelector('.toggle-switch')||(name==='diagnostics'?row.querySelector('.padding>.vstack>.vstack'):row.querySelector('.push-button.button-plain,.padding'))
     if(role==='menu')el=label==='More'?first(nav+'summary'):name==='sketch'?first('.scroll-view summary'):first('.select-menu')
     if(role==='editor')el=first('[data-dom-view]')
     if(role==='field')el=label.startsWith('Stage name')?first('textarea')?.closest('.overlay-layer'):all('textarea').at(-1)
     const box=el?.getBoundingClientRect()
     let actual=box?[box.x,box.y,box.width,box.height]:null
     if(box&&measurement==='visible pixels')actual=painted(box,role)
     const delta=actual?.map((n,i)=>n-frame[i])
     return {label,role,measurement,expected:frame,actual,delta,max:delta?Math.max(...delta.map(Math.abs)):null}
   })
 },{name,frames,png})
 fs.writeFileSync(dir+'/'+name+'.json',JSON.stringify(result,null,1))
 const bad=result.filter(r=>r.max==null||r.max>2)
 console.log(name,result.length-bad.length+'/'+result.length,bad.map(r=>r.label.slice(0,10)+' '+(r.delta?.map(n=>n.toFixed(1)).join('/')||'missing')).join(', '))
}
