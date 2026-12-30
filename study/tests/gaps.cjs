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
  await p.waitForTimeout(1700)
  assert.equal(await p.locator('#preview-excluded').innerText(),'⚠ Outside this build · Missing.swift')
  await p.evaluate(()=>{
    const box=document.createElement('div')
    box.id='test-rows'
    box.style='position:fixed;inset:180px 16px auto;padding:16px;background:white;z-index:3000'
    box.innerHTML='<div class="section-row"></div><a href="/files/page_12_1">Proof.html</a><div class="section-row"><span class="symbol-icon" data-lucide-fallback="true" data-symbol="unknown.test"></span> New icon</div>'
    document.querySelector('#embedded-app-root>main').append(box)
  })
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
