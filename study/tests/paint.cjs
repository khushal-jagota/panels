// Take a named chat run with at least one outgoing bubble and one reply.
const {chromium}=require('../../.study-tools/node_modules/playwright-core')
const assert=require('node:assert/strict')
const key=process.argv[2]
assert.match(key,/^[a-f0-9]{24}$/)
const url='http://127.0.0.1:48474/runs/'+key+'/'
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await b.newPage({viewport:{width:402,height:874}})
  await p.route('**/*',r=>{
    if(!r.request().url().startsWith(url))return r.abort()
    return r.continue()
  })
  await p.goto(url+'index.html')
  await p.waitForFunction(()=>document.body.dataset.route==='ready')
  await p.waitForTimeout(6200)
  for(const reset of [false,true]){
    const results=await p.evaluate(async reset=>{
      const items=[...document.querySelectorAll('.layout-item:has([data-clip-path])')]
      if(reset)for(const item of items){
        item.style.removeProperty('--rounded-corner')
        for(const shape of item.querySelectorAll('[data-shape-paint]'))shape.style.removeProperty('--shape-ink')
        item.querySelector(':scope>.backdrop-layer>.shape-layer')?.style.removeProperty('border-radius')
      }
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      return items.flatMap(item=>{
        const bg=item.querySelector('[data-background-shape][data-shape-geometry=css-radius]')
        if(!bg||!bg.getBoundingClientRect().width)return []
        const shadow=item.querySelector(':scope>.backdrop-layer>.shape-layer')
        const probe=document.createElement('span')
        probe.style.backgroundColor=bg.dataset.shapePaint
        document.body.append(probe)
        const requested=getComputedStyle(probe).backgroundColor
        probe.remove()
        return [{requested,actual:getComputedStyle(bg).backgroundColor,radius:getComputedStyle(bg).borderRadius,shadow:shadow?getComputedStyle(shadow).borderRadius:null}]
      })
    },reset)
    assert(results.length>=2)
    assert(results.some(r=>r.shadow))
    for(const row of results){
      assert.equal(row.actual,row.requested)
      if(row.shadow)assert.equal(row.shadow,row.radius)
    }
    console.log(results.length,'fills and corners checked',reset?'after a style reset':'on open')
  }
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,320));process.exitCode=1})
