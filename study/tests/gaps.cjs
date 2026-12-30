const {chromium}=require('../../.study-tools/node_modules/playwright-core')
const assert=require('node:assert/strict')
const key=process.argv[2]
assert.match(key,/^[a-f0-9]{24}$/)
const url='http://127.0.0.1:48474/runs/'+key+'/'
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await b.newPage({viewport:{width:402,height:874}})
  await p.route('**/*',r=>r.request().url()===url+'status.json'?r.fulfill({json:{omitted:['Missing.swift']}}):r.request().url().startsWith(url)?r.continue():r.abort())
  await p.goto(url+'index.html')
  await p.waitForFunction(()=>document.body.dataset.route==='ready')
  // The app can replace the navigation tree after the route opens.
  // Wait until the slide has ended and the destination has received its data
  // before inserting the three artificial unsupported controls.
  await p.waitForFunction(()=>{
    const dest=[...document.querySelectorAll('.navigation-destination')].at(-1)
    if(!dest||Math.abs(dest.getBoundingClientRect().x)>0.5)return false
    const text=dest.innerText
    if(window.lastContent!==text){
      window.lastContent=text
      window.changedAt=performance.now()
    }
    return text.trim() && performance.now()-window.changedAt>1200
  })
  assert.equal(await p.locator('#preview-excluded').innerText(),'⚠ Outside this build · Missing.swift')
  // Swift owns the navigation children. Verify the observer in the same
  // event loop turn, before Swift removes our artificial nodes on redraw.
  const markers=await p.evaluate(async()=>{
    const box=document.createElement('div')
    box.id='test-rows'
    box.style='position:fixed;inset:180px 16px auto;padding:16px;background:white;z-index:3000'
    box.innerHTML='<div class="section-row"></div><a href="/files/page_12_1">Proof.html</a><div class="section-row"><span class="symbol-icon" data-lucide-fallback="true" data-symbol="unknown.test"></span> New icon</div>'
    document.querySelector('#embedded-app-root>main').append(box)
    await Promise.resolve()
    const sample=el=>[el.dataset.missing,getComputedStyle(el,'::after').content,el.getBoundingClientRect().height]
    const result={states:[sample(box.firstElementChild),sample(box.querySelector('a'))],icon:box.querySelector('.missing')?.innerText}
    // A real row is emitted on every render. Reinsert the test markup
    // if Swift replaces it, so the same CSS can be checked after paint.
    const markup=box.innerHTML
    const observer=new MutationObserver(()=>{
      const main=document.querySelector('#embedded-app-root>main')
      if(main&&!document.querySelector('#test-rows .section-row')){
        box.innerHTML=markup
        main.append(box)
      }
    })
    observer.observe(document.body,{subtree:true,childList:true})
    return result
  })
  for(const state of markers.states){
   assert(state[0].includes('⚠')&&state[1]!=='none'&&state[2]>10)
  }
  assert.equal(markers.icon,'⚠')
  await p.waitForTimeout(300)
  for(const query of ['.section-row:first-child','a']){
   const state=await p.locator('#test-rows '+query).evaluate(el=>[el.dataset.missing,getComputedStyle(el,'::after').content,el.getBoundingClientRect().height])
   assert(state[0].includes('⚠')&&state[1]!=='none'&&state[2]>10)
  }
  assert.equal(await p.locator('#test-rows .missing').innerText(),'⚠')
  await p.screenshot({path:'../build-cache/gap-check.png'})
  console.log('Missing file, row, live link and icon marked')
 }finally{await b.close()}
})().catch(err=>{console.error(err.message.slice(0,320));process.exitCode=1})
