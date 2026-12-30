const {chromium}=require('../.study-tools/node_modules/playwright-core')
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
 const p=await b.newPage({viewport:{width:402,height:874}})
 p.setDefaultTimeout(4000)
 p.on('pageerror',e=>console.log(e.message.slice(0,200)))
 p.on('console',m=>{if(m.type()!=='log'||m.text().includes('size,')) console.log(m.text().slice(0,170))})
 await p.goto('http://127.0.0.1:48474/')
 await p.getByText('Chat',{exact:true}).click()
 const list=p.locator('[data-testid=conversation-thread]')
 async function check(name){
   await p.waitForTimeout(1400)
   console.log(name,await list.evaluate(el=>[el.clientWidth,el.clientHeight,el.scrollTop,el.scrollHeight,...[...el.querySelectorAll('[data-testid^="collection-item-"]')].map(e=>{
     const r=e.getBoundingClientRect();return Math.round(r.y)+'/'+Math.round(r.height)
   })]))
   await p.screenshot({path:'../build-cache/'+name+'.png'})
 }
 await check('opened')
 await check('settled')
 await list.hover()
 await p.mouse.wheel(0,-990)
 await check('up')
 await p.locator('textarea').last().fill("Can you make it darker?")
 await check('entered')
 await require('./layout.cjs')(p,'typing')
 await p.getByLabel("Send message",{exact:true}).click()
 await check('echo')
 await p.waitForTimeout(1400);await check('after');console.log((await p.locator('body').innerText()).slice(-180))
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,420));process.exitCode=1})
