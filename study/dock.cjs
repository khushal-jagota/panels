const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs')
const base='http://127.0.0.1:48474/'
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 const rows=[],errors=[]
 try {
  for(const back of (process.argv.includes('--trace')?['history']:['history','button'])){
   const p=await b.newPage({viewport:{width:402,height:874},locale:'en-GB'})
   p.setDefaultTimeout(4500)
   p.on('pageerror',e=>errors.push(e.message.slice(0,200)))
   await p.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort())
   const visit=async title=>{
     await p.getByText(title,{exact:true}).filter({visible:true}).first().click()
     const start=Date.now(),samples={}
     for(const ms of [500,1200,3000]){
       await p.waitForTimeout(Math.max(0,ms+start-Date.now()))
       samples[ms]=await p.evaluate(()=>{
         const line=document.querySelector('.navigation-destination:not([data-navigation-inactive],[data-transition-leaving]) [data-testid=conversation-line]')
         const legacy=document.querySelector('.navigation-destination:not([data-navigation-inactive],[data-transition-leaving]) [data-testid=conversation-input]')
         const box=document.querySelector('.navigation-destination:not([data-navigation-inactive],[data-transition-leaving]) [data-testid=conversation-input-box]')
         const input=legacy||Array.from(box?.querySelectorAll('[data-dom-view]')||[],e=>e.shadowRoot?.querySelector('textarea')).find(Boolean)
         const y=input?.getBoundingClientRect().y
         return line&&line.getBoundingClientRect().width>0&&y>750&&y<850?'visible':[!!line,!!input,y]
       })
       if(process.argv.includes('--trace')){
         fs.writeFileSync('../build-cache/dock-'+rows.length+'-'+ms+'.html',await p.content())
       }
       if(samples[ms]!=='visible')await p.screenshot({path:'../build-cache/dock-'+back+'-'+rows.length+'-'+ms+'.png'})
     }
     console.log(back,title,samples)
     rows.push({back,title,samples})
   }
   for(let round=0;round<(process.argv.includes("--trace")?1:2);round++){
    await p.goto(base)
    for(const title of ['Files','Lake studio','The Boss','Lake poster']){
      if(title==='Lake studio'||title==='The Boss'){
       if(back==='history')await p.evaluate(()=>history.back())
       else await p.locator('#phone-header button').click()
       await p.waitForTimeout(1200)
      }
      await visit(title)
    }
   }
   await p.close()
  }
 }finally{
   await b.close()
   fs.writeFileSync('../build-cache/dock.json',JSON.stringify({rows,errors},null,2))
   if(errors.length||rows.length!==(process.argv.includes("--trace")?4:16)||rows.some(r=>Object.values(r.samples).some(v=>v!=="visible")))process.exitCode=1
 }
})().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1})
