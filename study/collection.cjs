const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),assert=require('node:assert/strict')
;(async()=>{
 const browser=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
 const p=await browser.newPage({viewport:{width:402,height:874}})
 p.on('pageerror',e=>console.log(e.message.slice(0,200)))
 await p.goto('http://127.0.0.1:48474/')
 await p.getByText('Collection probe',{exact:true}).click({timeout:4000})
 const list=p.locator('[data-testid=conversation-thread]')
 const results=[]
 async function read(step){
   await p.waitForTimeout(600)
   const result=await list.evaluate(el=>{
     const clip=el.getBoundingClientRect()
     const cells=[...el.querySelectorAll('[data-testid^="collection-item-"]')]
     return {height:el.scrollHeight,y:el.scrollTop,visible:cells.filter(e=>{
       const r=e.getBoundingClientRect();return r.top<clip.bottom-.1&&r.bottom>clip.top+.1
     }).map(e=>e.innerText)}
   })
   console.log(step,result)
   results.push({step,...result})
   return result
 }
 await read("Open")
 await list.hover()
 await p.mouse.wheel(0,-1000)
 await read('Top')
 for(const cmd of ['Revise','Insert','Append']){
   await p.getByText(cmd,{exact:true}).click()
   await read(cmd)
 }
 await list.hover()
 await p.mouse.wheel(0,1000)
 await read('Bottom')
 await p.mouse.wheel(0,-1000)
 await read('Return')
 fs.writeFileSync('../build-cache/collection.json',JSON.stringify(results,null,2))
 assert.deepEqual(results.map(r=>r.height),[548,548,548,594,640,640,640])
 assert.deepEqual(results.at(-1).visible,['Lake 1','Lake 13','Revised','Lake 3'])
 assert.equal(results.at(-2).y,460)
 } finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
