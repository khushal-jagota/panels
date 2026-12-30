const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs')
const [url,dir]=process.argv.slice(2)
;(async()=>{
 const browser=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await browser.newPage({viewport:{width:402,height:874},deviceScaleFactor:3,locale:'en-GB'})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message.slice(0,200)))
  await p.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
  await p.goto(url+'index.html')
  await p.waitForFunction(()=>!!document.body.dataset.route,null,{timeout:20000})
  await p.waitForTimeout(4200)
  const state=await p.evaluate(()=>{
   const root=document.querySelector('#embedded-app-root>main')
   const read=root?.querySelector('[data-testid="review.markRead"]')
   return {route:document.body.dataset.route,title:root?.dataset.navigationTitle,depth:root?.dataset.navigationDepth,
     text:document.body.innerText,fields:[...document.querySelectorAll('input,textarea')].filter(e=>e.getBoundingClientRect().width).map(e=>[e.placeholder,e.value]),
     markReadDisabled:read?.matches(':disabled,[aria-disabled=true]'),warnings:[...document.querySelectorAll('.missing,[data-missing],[data-testid=preview-missing],[data-a11y-hint^="Preview • "],#preview-excluded')].map(e=>e.dataset.missing||e.title||e.textContent)}
  })
  state.fields=await p.locator('input:visible,textarea:visible').evaluateAll(nodes=>nodes.map(e=>[e.placeholder,e.value]))
  const plan=JSON.parse(fs.readFileSync(dir+'/state-route.json'))
  const draft=plan.find(step=>step.startsWith('!'))
  if(draft&&!state.fields.some(([,v])=>v===draft.slice(1)))state.route='draft missing'
  const sheet=!!await p.locator('.sheet-panel:visible').count()
  const inSheet=['Regular Staff server','Move the server here'].includes(plan.at(-1))
  const depth=plan.filter(step=>!step.startsWith('@')&&!step.startsWith('!')&&!['Tokens','7 days','Custom'].includes(step)).length-Number(inSheet)
  if(Number(state.depth)!==depth||sheet!==inSheet||state.text.includes('Unsupported in preview'))state.route='wrong destination'
  fs.writeFileSync(dir+'/state.json',JSON.stringify({...state,errors},null,2))
  if(state.route!=='ready' && !errors.length)await p.screenshot({path:dir+'/diagnostic.png'})
  if(state.text.includes('Build status unavailable')||state.route!=='ready'||errors.length||!state.text.trim()||Number(state.depth)<1)throw Error('Page unavailable. '+JSON.stringify(errors))
  await p.screenshot({path:dir+'/screen.png'})
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message.slice(0,250));process.exitCode=1})
