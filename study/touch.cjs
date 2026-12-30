const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
 const p=await b.newPage({viewport:{width:402,height:874},hasTouch:true,isMobile:true})
 p.setDefaultTimeout(7500)
 const cdp=await p.context().newCDPSession(p)
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message.slice(0,200)))
 await p.goto('http://127.0.0.1:48474/preview.html')
 const f=p.frameLocator('iframe')
 await f.getByText('The Boss',{exact:true}).tap()
 await f.locator('[data-testid=conversation-line]').tap()
 const list=f.locator('[data-testid=conversation-thread]')
 const results=[]
 async function read(step){
   const value=await list.evaluate(el=>{
     const clip=el.getBoundingClientRect()
     const all=[...el.querySelectorAll('[data-testid^="collection-item-"]')]
     return {height:el.scrollHeight,viewport:el.clientHeight,y:el.scrollTop,visible:all.filter(e=>{
       const r=e.getBoundingClientRect();return r.top<clip.bottom-.1&&r.bottom>clip.top+.1
     }).map(e=>e.innerText)}
   })
   console.log(step,value.y,value.height,value.visible[0],value.visible.at(-1))
   results.push({step,...value})
   await p.screenshot({path:'../build-cache/'+step+'.png'})
   return value
 }
 await list.waitFor()
 await p.waitForTimeout(4200)
 const start=await read('chatBottom')
 const touch=(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:195,y}]:[]})
 await touch('touchStart',220)
 for(let y=235;y<680;y+=20){await touch('touchMove',y);await p.waitForTimeout(16)}
 await touch('touchEnd',null)
 await p.waitForTimeout(2400)
 const top=await read('chatDrag')
 await f.getByText('Latest',{exact:true}).tap()
 await p.waitForTimeout(2500)
 const back=await read('chatLatest')
 await f.locator('textarea').last().fill("Can you make it darker?")
 await f.getByLabel('Send message',{exact:true}).tap()
 await f.getByText("Can you make it darker?",{exact:true}).first().waitFor()
 await p.waitForTimeout(3000)
 const sent=await read('chatSent')
 fs.writeFileSync('../build-cache/chat-touch.json',JSON.stringify({results,errors},null,2))
 assert.equal(errors.length,0)
 assert.ok(Math.abs(start.height-start.viewport-start.y)<2)
 assert.ok(await f.getByText('Latest',{exact:true}).count()===0)
 assert.ok(top.y<back.y-120)
 assert.ok(Math.abs(back.height-back.viewport-back.y)<2)
 assert.equal(sent.visible.at(-1),'Can you make it darker?')
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,420));process.exitCode=1})
