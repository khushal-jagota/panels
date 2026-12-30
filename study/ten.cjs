const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),path=require('node:path')
const dir='../build-cache/ten'
fs.mkdirSync(dir,{recursive:true})
const names=['settings','appearance','notifications','updates','devices','review','types','design','usage','diagnostics']
async function run(){
 const browser=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',args:['--disable-dev-shm-usage']})
 try{
 const p=await browser.newPage({viewport:{width:402,height:874},deviceScaleFactor:3})
 const errors=[]
 p.on('pageerror',e=>errors.push(e.message.slice(0,110)))
 p.on('response',r=>{if(r.status()>=400)errors.push(new URL(r.url()).pathname)})
 p.setDefaultTimeout(4500)
 const out={}
 const click=async title=>{
   if(title==='Back')await p.locator('#phone-header button').click()
   else await p.getByText(title,{exact:true}).first().click()
   await p.waitForTimeout(670)
 }
 async function shot(name,...steps){
   for(const step of steps)await click(step)
   if(name==='diagnostics')await p.getByText('100%',{exact:true}).first().waitFor()
   await p.waitForTimeout(260)
   await p.screenshot({path:dir+'/'+name+'.png',scale:'css'})
   await p.screenshot({path:dir+'/'+name+'3.png'})
   fs.writeFileSync(dir+'/'+name+'.html',await p.content())
   await require('./measure.cjs')(p,name)
   const data=await p.evaluate(()=>{
     const result=[]
     for(const e of document.querySelectorAll('body *')){
       if(![...e.childNodes].some(n=>n.nodeType===3&&n.data.trim())&&!e.matches('input,textarea'))continue
       const r=e.getBoundingClientRect()
       if(!r.width||!r.height||r.y<0||r.y>874||!e.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue
       const s=getComputedStyle(e)
       result.push([e.textContent.trim()||e.placeholder,s.fontFamily,s.fontSize,s.fontWeight,...[r.x,r.y,r.width,r.height].map(Math.round)])
     }
     return result
   })
   console.log(name,[...new Set(data.map(row=>row[1]))].join('|'),data.length)
   out[name]=data
 }
 await p.goto('http://127.0.0.1:48474/')
 await shot('settings','Settings')
 await shot('appearance','Appearance')
 await shot('notifications','Back','Notifications','Turn on')
 await shot('updates','Back','Updates','Try now')
 await shot('devices','Back','Devices')
 await shot('usage','Back','Usage')
 await shot('diagnostics','Back','Diagnostics')
 await p.goto('http://127.0.0.1:48474/')
 await shot('types','Task types')
 await shot('design','Design')
 await p.goto('http://127.0.0.1:48474/')
 await shot('review','Review')
 fs.writeFileSync(dir+'/fonts.json',JSON.stringify(out,null,1))
 if(errors.length)throw Error(errors.join(', '))
 const page=await browser.newPage({viewport:{width:2070,height:1778}})
 const content='<!doctype html><html lang="en"><meta charset="utf-8"><title>Regular Staff</title><style>body{display:grid;grid-template-columns:repeat(5,402px);gap:10px;background:#d9d6d1;margin:10px}img{width:402px;height:874px}</style>'+names.map(n=>'<img alt="'+n+'" src="'+n+'3.png">').join('')+'</html>'
 fs.writeFileSync(dir+'/sheet.html',content)
 await page.goto('file://'+path.resolve(dir,'sheet.html'))
 await page.screenshot({path:dir+'/sheet.png',fullPage:true})
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e.message.slice(0,350));process.exitCode=1})
