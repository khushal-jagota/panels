const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),path=require('node:path')
const five=process.argv.includes('--five'),update=process.argv.includes('--updated'),dir=five?(update?'../artifacts/after-five':'../artifacts/blind-five'):(update?'../artifacts/two':'../artifacts/blind')
fs.mkdirSync(dir,{recursive:true})
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',args:['--disable-dev-shm-usage']})
 try{
 const p=await b.newPage({viewport:{width:402,height:874},deviceScaleFactor:3,locale:'en-GB'})
 p.on('pageerror',e=>console.log(e.message.slice(0,160)))
 p.setDefaultTimeout(4500)
 const click=async title=>{
   if(title==='Back')await p.locator('#phone-header button').click()
   else await p.getByText(title,{exact:true}).filter({visible:true}).first().click()
   await p.waitForTimeout(420)
 }
 async function shot(name,...steps){
   for(const step of steps)await click(step)
   await p.waitForTimeout(five?(name==='chat'?4200:1350):280)
   async function listShape(){
     const shape=await p.evaluate(()=>{
       const cells=[...document.querySelectorAll('[data-testid^="collection-item-"]')]
       return cells.map(c=>{const box=c.getBoundingClientRect();return [box.top,box.bottom]})
     })
     if(shape.length!==18||shape.some(([y],i)=>i&&y<shape[i-1][1]-.5))throw Error('Chat has overlapping or missing rows')
     return JSON.stringify(shape)
   }
   const before=name==='chat'&&update?await listShape():null
   const file=dir+'/'+name
   if(!update&&fs.existsSync(file+'3.png'))throw Error('An existing blind capture must stay unchanged.')
   await p.screenshot({path:file+'.png',scale:'css'})
   await p.screenshot({path:file+'3.png'})
   fs.writeFileSync('../build-cache/'+name+(update?'-updated':'-blind')+'.html',await p.content())
   const data=await p.evaluate(updateMode=>{
     const result=[]
     for(const e of document.querySelectorAll('body *')){
       const r=e.getBoundingClientRect()
       if(!r.width||!r.height||r.y<0||r.y>900||!e.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue
       const s=getComputedStyle(e)
       const key=String(e.classList[0]||e.tagName)
       result.push(' '.repeat(depth(e))+key+' '+[r.x,r.y,r.width,r.height].map(n=>Math.round(n*10)/10).join(' ')+' '+(e.children.length?'':e.textContent||e.placeholder||'').slice(0,45))
     }
     function depth(e){return e.parentElement?1+depth(e.parentElement):0}
     if(updateMode)result.push('bar-bottom 0 '+parseFloat(getComputedStyle(document.querySelector('#embedded-app-root>main')).getPropertyValue('--bar'))+' 0 0')
     return result.join('\n')
   },update)
   if(before&&before!==await listShape())throw Error('Chat moved between the screenshot and the saved measurements')
   fs.writeFileSync(file+'.txt',data)
 }
 await p.goto('http://127.0.0.1:48474/')
 if(five) {
   await shot('chief','The Boss')
   await shot('worker','Lake poster')
   for(const [name,title] of [['manager','Lake studio'],['file','Files'],['chat','Chat']]){
     await p.goto('http://127.0.0.1:48474/')
     await shot(name,title)
   }
 } else {
 await shot('machines','Settings','Machines')
 await shot('backends','Back','Backends')
 }
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,350));process.exitCode=1})
