const {chromium}=require('../.study-tools/node_modules/playwright-core')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const key=process.argv[2]
assert(/^[a-f0-9]{24}$/.test(key))
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await b.newPage({viewport:{width:402,height:874}})
  p.on('pageerror',e=>console.log(e.message.slice(0,200)))
  await p.goto('file://'+path.resolve('../artifacts/merged-apple/3165-after.png'))
  await p.screenshot({path:'../build-cache/apple-move.png'})
  await p.goto('http://127.0.0.1:48474/runs/'+key+'/index.html')
  await p.waitForFunction(()=>document.body.dataset.route==='ready',null,{timeout:16000})
  const results=[]
  async function measure(label) {
   await p.waitForTimeout(700)
   const result=await p.evaluate(()=>{
     const panel=document.querySelector('.sheet-panel')
     const box=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(n=>Math.round(n*100)/100)}
     const paragraph=[...panel.querySelectorAll('span')].find(e=>e.textContent.startsWith('The server pauses'))
     return {panel:box(panel),selected:panel.dataset.presentationDetentSelection,style:panel.style.cssText.slice(0,150),
       paragraph:box(paragraph),lineHeight:getComputedStyle(paragraph).lineHeight,fields:[...panel.querySelectorAll('input')].map(e=>[box(e),e.value,e.placeholder]),
       grab:getComputedStyle(panel,':before').display,title:box(document.querySelector('#phone-header h2')),disabled:panel.querySelector('[data-testid=sheet-confirm]').matches(':disabled,[aria-disabled=true]')}
   })
   console.log(label,JSON.stringify(result))
   results.push(result)
   await p.screenshot({path:'../build-cache/move-'+label+'.png'})
   return result
  }
  const first=await measure('initial')
  for(const [name,y] of [['up',85],['down',540]]){
   const start=results.at(-1).panel[1]+11
   await p.mouse.move(201,start);await p.mouse.down();await p.mouse.move(201,y,{steps:10});await p.mouse.up()
   await measure(name)
  }
  fs.writeFileSync('../build-cache/move.json',JSON.stringify(results,null,2))
  assert.equal(first.lineHeight,'21px');assert(first.disabled)
  assert(first.panel[1]>400&&first.panel[1]<445)
  assert(results[1].panel[1]<100)
  assert.deepEqual(first.panel,results[2].panel)
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,250));process.exitCode=1})
