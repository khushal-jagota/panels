const {chromium}=require('../.study-tools/node_modules/playwright-core');
const fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',args:['--disable-dev-shm-usage']})
 try {
 const p=await browser.newPage({viewport:{width:402,height:874},deviceScaleFactor:3})
 p.on('pageerror',e=>console.log(e.message.slice(0,200)))
 p.on('console',m=>{if(['warning','error'].includes(m.type()))console.log(m.text().slice(0,170))})
 p.setDefaultTimeout(2800)
 await p.goto('http://127.0.0.1:48474/')
 await p.locator('#embedded-app-root>main').waitFor({state:'visible',timeout:15000})
 const capture=async (name)=>{
 await require('./layout.cjs')(p,name)
 await require('./measure.cjs')(p,name)
 console.log(name,(await p.locator('body').innerText()).slice(0,380))
 fs.writeFileSync('../build-cache/'+name+'.html',await p.content())
 await p.screenshot({path:'../build-cache/'+name+'.png'})
 await p.screenshot({path:'../build-cache/'+name+'1.png',scale:'css'})
 }
 await capture('home')
 for(const action of process.argv.slice(2)){
 const name=action.split('=')[0],label=action.slice(name.length+1)
 if(label==="BACK")await p.evaluate(()=>history.back())
 else if(label.startsWith('@'))await p.locator(label.slice(1)).first().click()
 else if(label.startsWith('!'))await p.locator('input,textarea').last().fill(label.slice(1))
 else await p.getByText(label,{exact:true}).filter({visible:true}).first().click()
 await p.waitForTimeout(1200)
 if(label.includes("conversation-line")||label==="Chat")await p.waitForTimeout(3000)
 if(label==="Review")await p.locator('[data-testid="picture"] img').first().waitFor({state:"visible",timeout:8500})
 if(label==="Lake poster")await p.waitForTimeout(3300)
 await capture(name)
 if(name==='sealed')console.log(await p.locator('iframe').evaluate(f=>[f.sandbox.value,f.contentDocument===null,f.srcdoc.slice(0,100)]),await p.frameLocator('iframe').locator('body').innerText())
 if(name==='appearance')console.log(await p.getByText('Theme',{exact:true}).first().evaluate(e=>{ const r=document.createRange(); r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r);return [s.toString(),getComputedStyle(e).userSelect] }))
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message.slice(0,430));process.exitCode=1})
