module.exports=async(p,name)=>{
 const data=await p.evaluate(()=>{
 const active=document.querySelector('#embedded-app-root>main'), top=active.querySelector('.sheet-panel')||active.lastElementChild
 const vals=(e)=>{
   const {x,y,width,height}=e.getBoundingClientRect()
   return [x,y,width,height].map(v=>Math.round(v*10)/10)
 }
 const output=[]
 const walk=(e,d=0)=>{
    if(!e) return
    const style=getComputedStyle(e)
    output.push(" ".repeat(d)+(e.classList[0]||e.tagName)+' '+vals(e).join(' ')+' '+[style.display,style.position,style.padding,style.gap,style.flex,style.transform].join(' '))
    if(e.tagName==='SPAN'||e.tagName==='svg')return
    const children=[...e.children]
    for(const c of children.slice(0,e.matches('.list-view')?1:e.matches('.section-rows')?2:6))walk(c,d+1)
 }
 walk(top)
 return output
 })
 require('node:fs').writeFileSync('../build-cache/'+name+'.txt',data.join('\n'))
}
