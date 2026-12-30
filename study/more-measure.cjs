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
     const pad=0
     const x=Math.floor((box.x-pad)*3),y=Math.floor((box.y-pad)*3),w=Math.ceil((box.width+pad*2)*3),h=Math.min(canvas.height-y,Math.ceil((box.height+pad*2)*3))
     if(h<=0||w<=0)return null
     const data=c.getImageData(x,y,w,h).data
     let l=w,t=h,r=-1,b=-1
     for(let j=0;j<h;j++)for(let i=0;i<w;i++){
       const index=(j*w+i)*4,red=data[index],green=data[index+1],blue=data[index+2]
       const ink=role==='row'?blue>=252:role==='button'?red<244||green<225:Math.min(red,green,blue)<218
       if(ink){l=Math.min(i,l);t=Math.min(j,t);r=Math.max(i,r);b=Math.max(j,b)}
     }
     return r<0?null:[(x+l)/3,(y+t)/3,(r-l+1)/3,(b-t+1)/3]
   }
   const all=s=>[...document.querySelectorAll(s)].filter(e=>e.getClientRects().length&&e.checkVisibility({opacityProperty:true,visibilityProperty:true}))
   const first=s=>all(s)[0]
   const active=document.querySelector('#embedded-app-root>main').lastElementChild
   const nodes=s=>[...active.querySelectorAll(s)].filter(e=>e.getClientRects().length)
   const rows=nodes('.section-row'),headers=nodes('.section-heading,.section-trailer')
   let row,scope,index=0,section=0,option=0
   const leaf=(text,root)=>[...(root||active).querySelectorAll('span')].find(e=>!e.children.length&&e.textContent.trim()===text)
   return frames.map(({label,role,frame,measurement})=>{
     let el
     if(role==='title')el=first('#phone-header h1')
     if(role==='row')scope=el=row=name==='design'?active.querySelector('.scroll-view>.padding>.vstack>.backdrop-layer'):rows[index++]
     if(role==='header')scope=el=headers[section++]
     if(role==='image')el=row.querySelector('img')
     if(role==='text')el=leaf(label,scope)|| (label.startsWith('Check the')?row.querySelector('.rich-text-run'):null)
     if(role==='switch')el=row.querySelector('input.check-input')
     if(role==='button'){
       if(label==='Back')el=first('#phone-header button')
       else if(label.startsWith('Open '))el=row.querySelector('button>.hstack')
       else if(label==='Restore')el=leaf(label,row)?.closest('.backdrop-layer')
       else if(label==='Popular')el=leaf(label,scope)?.closest('.backdrop-layer')
       else if(label.startsWith('Connect ')||label==='Add link')el=row.querySelector('.button-custom>.backdrop-layer')
       else el=leaf(label.startsWith('Edit ')?'Edit':label,scope)
     }
     if(role==='menu')el=row.querySelector('summary')
     if(role==='option')el=nodes('[data-testid^="connection-choice."],[data-testid^="connection-permission."]')[option++]
     if(role==='checkmark')el=row.querySelector('[data-symbol="checkmark"]')
     if(role==='field')el=row.querySelector('input')
     if(role==='copy area')el=row.querySelector('.toggle-switch,.navigation-link,.push-button')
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
