const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),path=require('node:path')
const dir='../build-cache/nine',apple='../artifacts/apple/nine'
fs.mkdirSync(dir,{recursive:true})
const names=['appearance','notifications','devices','updates','limits','diagnostics','sketch','schedules','tokens']
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',args:['--disable-dev-shm-usage']})
 try{
 const p=await b.newPage({viewport:{width:402,height:874},deviceScaleFactor:3})
 p.on('pageerror',e=>console.log(e.message.slice(0,160)))
 p.setDefaultTimeout(4500)
 const click=async title=>{
   if(title==='Back')await p.locator('#phone-header button').click()
   else await p.getByText(title,{exact:true}).filter({visible:true}).first().click()
   await p.waitForTimeout(420)
 }
 async function shot(name,...steps){
   for(const step of steps)await click(step)
   await p.waitForTimeout(280)
   const file=dir+'/'+name
   await p.screenshot({path:file+'.png',scale:'css'})
   await p.screenshot({path:file+'3.png'})
   fs.writeFileSync(file+'.html',await p.content())
   const data=await p.evaluate(()=>{
     const result=[]
     for(const e of document.querySelectorAll('body *')){
       const r=e.getBoundingClientRect()
       if(!r.width||!r.height||r.y<0||r.y>900||!e.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue
       const s=getComputedStyle(e)
       const key=String(e.classList[0]||e.tagName)
       result.push(' '.repeat(depth(e))+key+' '+[r.x,r.y,r.width,r.height].map(n=>Math.round(n*10)/10).join(' ')+' '+(e.children.length?'':e.textContent||e.placeholder||'').slice(0,45))
     }
     function depth(e){return e.parentElement?1+depth(e.parentElement):0}
     return result.join('\n')
   })
   fs.writeFileSync(file+'.txt',data)
   if(fs.existsSync('study/nine-measure.cjs'))await require('./nine-measure.cjs')(p,name,dir,apple)
 }
 if(!process.argv.includes('sheet')){
 await p.goto('http://127.0.0.1:48474/')
 await click('Settings')
 for(const [name,...steps] of [['appearance','Appearance'],['notifications','Back','Notifications','Turn on'],['devices','Back','Devices'],['updates','Back','Updates','Try now'],['limits','Back','Usage'],['tokens','Tokens','7 days'],['diagnostics','Back','Diagnostics'],['schedules','Back','Schedules'],['sketch','Back','Task types','Design','Sketch']])await shot(name,...steps)
 }
 for(let i=0;i<names.length;i+=3){
 const page=await b.newPage({viewport:{width:1572,height:568}})
 const content='<!doctype html><meta charset="utf-8"><title>Comparison</title><style>body{display:flex;gap:4px;background:#d9d6d1;margin:0}img{width:258px;height:auto}</style>'+names.slice(i,i+3).map(n=>'<img alt="Apple" src="../../artifacts/apple/nine/'+n+'.png"><img alt="Browser" src="'+n+'3.png">').join('')
 fs.writeFileSync(dir+'/sheet.html',content)
 await page.goto('file://'+path.resolve(dir,'sheet.html'))
 await page.screenshot({path:dir+'/sheet'+i+'.png'})
 await page.close()
 }
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,350));process.exitCode=1})
