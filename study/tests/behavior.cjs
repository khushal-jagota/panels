// Run with study/limited.sh and a named Manager build using the default data.
const {chromium}=require('../../.study-tools/node_modules/playwright-core')
const assert=require('node:assert/strict')
const key=process.argv[2]
assert.match(key,/^[a-f0-9]{24}$/)
const url='http://127.0.0.1:48474/runs/'+key+'/'
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await b.newPage({viewport:{width:1150,height:940},locale:'en-GB'})
  p.setDefaultTimeout(15000)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',r=>{
   if(!r.request().url().startsWith(url))return r.abort()
   return r.continue()
  })
  await p.goto(url+'preview.html')
  const phone=p.frameLocator('iframe[title="Regular Staff app"]')
  const title=phone.locator('span[data-layout-leaf=text]:visible').filter({hasText:/^Lake studio$/}).last()
  const size=()=>title.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))
  await phone.locator('body[data-route=ready]').waitFor()
  await p.waitForTimeout(2200)
  assert.equal(await size(),28)
  for(const [category,points] of [['xxxLarge',34],['large',28]]){
    await p.locator('#type-size').selectOption(category)
    await phone.locator('[data-dynamic-type-size="'+category+'"]:visible').first().waitFor()
    await p.waitForTimeout(900)
    assert.equal(await size(),points)
    assert.equal(await phone.locator('#type-warning:visible').count(),category==='large'?0:1)
  }
  const marks=await phone.locator('body').evaluate(async body=>{
    const mock=document.createElement('div')
    // A missing dimension and a negative cell offset must leave an in-image marker.
    mock.innerHTML='<div class="sheet-panel" data-presentation-detent-selection="unsupported"></div><div class="scroll-view" style="padding-top:40px"><div data-testid="collection-content"><div data-testid="collection-item-0" style="top:-20px!important">Text</div></div></div>'
    body.append(mock)
    await new Promise(resolve=>setTimeout(resolve,750))
    const result=Array.from(mock.querySelectorAll('[data-sheet-warning],[data-inset-error]'),e=>getComputedStyle(e,'::after').content)
    mock.remove()
    return result
  })
  assert.equal(marks.length,2)
  assert(marks.every(s=>s.includes('⚠')))
  const settled=await phone.locator('body').evaluate(async body=>{
    const mock=document.createElement('div')
    mock.className='sheet-panel'
    mock.style.cssText='position:fixed;inset:auto 0 0;height:100px'
    body.append(mock)
    const move=async end=>{
      await mock.animate([{transform:'translateY(50px)'},{transform:'translateY('+end+'px)'}],{duration:480,fill:'forwards'}).finished
      await new Promise(resolve=>setTimeout(resolve,400))
      return mock.dataset.sheetWarning||''
    }
    const landing=await move(0)
    mock.dataset.presentationDetentSelection='medium'
    const misplaced=await move(30)
    mock.remove()
    return [landing,misplaced]
  })
  assert.equal(settled[0],'')
  assert.match(settled[1],/Sheet bounds/)
  assert.deepEqual(errors,[])
  console.log('Manager title 28 → 34 → 28. The type, sheet and first-row markers appeared. Only the misplaced sheet kept a warning.')
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,320));process.exitCode=1})
