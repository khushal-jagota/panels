const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict')
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
 for(const width of [390,1280]){
  const p=await b.newPage({viewport:{width,height:844},hasTouch:width<500})
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  for(const name of ['findings','field']){
    await p.goto('file://'+path.resolve('../artifacts/'+name+'.html'))
    const report=await p.evaluate(()=>({
      missing:[...document.images].filter(e=>!e.naturalWidth).map(e=>e.alt),
      links:[...document.querySelectorAll('[href^="/files/"]')].map(e=>e.getAttribute('href').split('/artifacts/')[1]),
      overflow:document.documentElement.scrollWidth>innerWidth+1
    }))
    assert.deepEqual(report.missing,[])
    for(const f of report.links)assert(fs.existsSync('../artifacts/'+f),f)
    assert(!report.overflow)
    if(name==='findings'){
      assert.equal(await p.locator('.stack img').count(),6)
      await p.locator('summary').first().click()
      await p.locator('input').first().fill('90')
      assert.match(await p.locator('.stack').first().locator('img').last().evaluate(i=>i.style.clipPath),/10%/)
    }
    console.log(width,name,report.links.length,'links')
  }
  for(const id of process.argv.slice(2)){
    assert(/^[a-f0-9]{24}$/.test(id))
    const local='../build-cache/browser/runs/'+id+'/'
    const data=JSON.parse(fs.readFileSync(local+'result.json'))
    const url='http://127.0.0.1:48474/runs/'+id+'/'
    await p.goto(url)
    if(data.error){
      await p.getByText('Cannot show this revision.',{exact:false}).first().waitFor({timeout:3000})
      assert.equal(await p.locator('iframe').count(),0)
    }else{
      const frame=p.frames().find(f=>f.url()===url+'index.html')
      assert(frame)
      await frame.waitForFunction(()=>document.body.dataset.route==='ready',null,{timeout:18000})
      if(width<500)await p.locator('a.info').click()
    }
    assert(await p.locator('aside').isVisible())
    const notes=await p.locator('aside').innerText()
    for(const path of data.excluded.concat(data.included))assert(notes.includes(path),path)
    console.log(width,data.page,data.error?'diagnostic':'opened',data.excluded.length,'exclusions')
  }
  assert.deepEqual(errors,[])
  await p.close()
 }
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
