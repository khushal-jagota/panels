// Exercise the deployed WASM through its public controls. Never contact an app server.
const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),assert=require('node:assert/strict')
const base='http://127.0.0.1:48474/',dir='../build-cache/flows/'
fs.mkdirSync(dir,{recursive:true})
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 const results=[],errors=[]
 try {
 const p=await b.newPage({viewport:{width:402,height:874},locale:'en-GB'})
 p.setDefaultTimeout(3200)
 p.on('pageerror',e=>errors.push(e.message.slice(0,200)))
 await p.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort())
 const text=t=>p.getByText(t,{exact:true}).filter({visible:true}).first()
 const by=id=>p.locator('[data-testid="'+id+'"]:visible').first()
 const wait=ms=>p.waitForTimeout(ms)
 async function click(e){await (typeof e==='string'?text(e):e).click();await wait(520)}
 async function start(t){await p.goto(base);await click(t)}
 const back=()=>click(p.locator('#phone-header button'))
 const seen=async t=>p.getByText(t,{exact:false}).filter({visible:true}).first().waitFor()
 const read=async()=>p.locator('body').innerText()
 async function test(name,run){
   if(process.argv[2]&&!name.match(process.argv[2]))return
   try{
     const value=await run()
     console.log('PASS',name,value||'')
     results.push({name,pass:true,value})
   } catch(e) {
     const issue=e.message.slice(0,160)
     console.log('FAIL',name,issue,(await read()).slice(-180))
     await p.screenshot({path:dir+name+'.png'})
     results.push({name,pass:false,issue})
   }
 }
 await test('rows',async()=>{
   await start('Settings')
   const pages=[]
   for(const name of ['Updates','Appearance','Notifications','Managers and staff','Task types','Schedules','Archived','Connections','Usage','Devices','Machines','Backends','Diagnostics']){
     await click(name)
     const nav=p.locator('#embedded-app-root>main')
     assert.equal(await nav.getAttribute('data-navigation-depth'),'2')
     const title=await nav.getAttribute('data-navigation-title')
     assert.ok(title&&title!=='Settings')
     assert.doesNotMatch(await read(),/Unsupported in preview/)
     pages.push(title)
     await back()
     await text('Appearance').waitFor()
   }
   return pages.join(', ')
 })
 await test('address',async()=>{
   await start('Settings')
   await click('Regular Staff server')
   const field=p.locator('input:visible').first()
   await field.fill('http://bad.example.org/path')
   await click('Save')
   await seen('Enter an HTTPS')
   await click('Cancel')
   await click('Regular Staff server')
   assert.equal(await field.inputValue(),'https://demo.example.org')
   await field.fill('https://studio.example.org')
   await click('Save')
   await seen('studio.example.org')
 })
 await test('theme',async()=>{
   await start('Settings')
   await click('Appearance')
   await click('Dark')
   const state=await text('Dark').evaluate(e=>e.closest('[role=radio]')?.getAttribute('aria-checked'))
   assert.equal(state,'true')
   await seen('only draws the light theme')
   await click('System')
   return 'Dark selection only. Colors require native verification.'
 })
 await test('movement',async()=>{
   await start('Task types')
   async function move(e){
     await p.evaluate(()=>{
       window.recording=true
       const x=[]
       function watch(){
         for(const el of document.querySelectorAll('.navigation-destination')){
           const v=el.getBoundingClientRect().x
           if(Math.abs(v)>1&&Math.abs(v)<401)x.push(Math.round(v))
         }
         if(window.recording)requestAnimationFrame(watch)
       }
       watch()
       window.sequence=x
       return true
     })
     await click(e)
     return p.evaluate(()=>{window.recording=false;return [...new Set(window.sequence)]})
   }
   const push=await move('Design')
   await seen('Sketch')
   const pop=await move(p.locator('#phone-header button'))
   await seen('Writing')
   console.log('intermediate positions',push.length,pop.length)
   assert.ok(push.length&&pop.length&&keyCheck(push,pop))
   function keyCheck(...a){return a.every(v=>v.some(x=>x>0))}
   return {push,pop}
 })
 await test('reply',async()=>{
   await start('Review')
   await p.locator('textarea:visible').last().fill('More blue')
   await wait(350)
   await click(p.locator('button[aria-label="Send message"]:visible').first())
   await seen('Reply saved locally')
   await seen('More blue')
 })
 for(const [name,id,expected] of [['read','review.markRead','Marked read'],['skip','review.skip','Skipped'],['open','review.openConversation','conversation-thread'],['photo','picture','full-screen-cover']]){
    await test(name,async()=>{
      await start('Review')
      if(name==='photo'){
        const image=by(id).locator('img').first()
        await image.waitFor({state:'visible'})
        assert.ok(await image.evaluate(i=>i.complete&&i.naturalWidth>0&&i.naturalHeight>0))
      }
      await click(by(id))
      if(name==='open')await by(expected).waitFor()
      else if(name==='photo')await p.locator('.full-screen-cover:visible').first().waitFor()
      else await seen(expected)
    })
 }
 await test('menu',async()=>{
    await start('Review')
    await click(by('review.actions').locator('summary'))
    assert.ok(!(await read()).includes('Mark all read'))
    await seen('Page actions')
    await click('Page actions')
    await p.locator('.sheet-panel:visible').first().waitFor()
    return (await read()).slice(-130)
 })
 await test('return',async()=>{
    await start('Files'); await seen('white boat')
    for(const t of ['Lake studio','The Boss']){
     await back()
     await click(t)
     await by('conversation-line').waitFor()
    }
    await click('Lake poster')
    await by('conversation-line').waitFor()
    await click('Brief')
    await seen('Approved')
 })
 await test('failedCheck',async()=>{
    await start('Settings')
    const build=await p.locator('meta[name=build]').getAttribute('content')
    let phase='checking'
    await p.route('**/status.json',r=>r.fulfill({json:{phase,build,error:'Test diagnostic'}}))
    await seen('Checking new build')
    phase='failed'
    await seen('Swift check failed')
    await seen('Test diagnostic')
    await p.screenshot({path:dir+'simulated.png'})
    return 'Simulated failure after serving an actual build'
 })
 }finally{
   fs.writeFileSync(dir+'results.json',JSON.stringify({results,errors},null,2))
   await b.close()
   if(errors.length||results.some(r=>!r.pass))process.exitCode=1
 }
})().catch(e=>{console.error(e.message.slice(0,280));process.exitCode=1})
