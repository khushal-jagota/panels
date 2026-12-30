// Test every route on one stock build, with its normal browser script and inputs.
// Use an existing named run. Substitute only the requested tap sequence.
const fs=require('node:fs')
const {chromium}=require('../.study-tools/node_modules/playwright-core')
const plans=require('./pages.json')
const id=process.argv[2]
if(!/^[a-f0-9]{24}$/.test(id))throw Error('Supply a local named run ID')
const base='http://127.0.0.1:48474/runs/'+id+'/'
const tests=process.argv.slice(3)
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const results=[]
  for(const [name,plan] of Object.entries(plans)){
   if(tests.length?!tests.includes(name):['Server move','Choose program'].includes(name))continue
   const p=await b.newPage({viewport:{width:402,height:874},locale:'en-GB'})
   const errors=[]
   p.on('pageerror',e=>errors.push(e.message.slice(0,120)))
   await p.route('**/*',async r=>{
    if(!r.request().url().startsWith(base))return r.abort()
    if(r.request().url()!==base+'index.html')return r.continue()
    const response=await r.fetch()
    const body=(await response.text()).replace(/<meta name="route" content="[^"]*">/, '<meta name="route" content="'+JSON.stringify(plan).replaceAll('"','&quot;')+'">')
    return r.fulfill({response,body})
   })
   await p.goto(base+'index.html')
   await p.waitForFunction(()=>!!document.body.dataset.route,null,{timeout:25000})
   await p.waitForTimeout(1200)
   const result=await p.evaluate(()=>{
     const main=document.querySelector('#embedded-app-root>main'),sheet=document.querySelector('.sheet-panel')
     const visible=e=>e.getBoundingClientRect().width>0
     return {route:document.body.dataset.route,depth:main?.dataset.navigationDepth,title:main?.dataset.navigationTitle,sheet:sheet&&visible(sheet),text:document.body.innerText.slice(0,170),values:[...document.querySelectorAll('textarea,input')].filter(visible).map(e=>e.value),warning:document.querySelector('#feedback')?.innerText}
   })
   console.log(name,JSON.stringify(result))
   results.push({name,...result,errors})
   await p.close()
  }
  fs.writeFileSync('../build-cache/route-test.json',JSON.stringify(results,null,2))
  if(results.some(s=>s.route!=='ready'||s.errors.length||!Number(s.depth)||s.text.includes('Unsupported in preview')))process.exitCode=1
 }finally{await b.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1})
