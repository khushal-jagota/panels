const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),assert=require('node:assert/strict')
const id=process.argv[2]
assert(/^[a-f0-9]{24}$/.test(id))
const base='http://127.0.0.1:48474/runs/'+id+'/'
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 const results=[],errors=[]
 try {
  const p=await b.newPage({viewport:{width:402,height:874}})
  p.on('pageerror',e=>errors.push(e.message))
  p.setDefaultTimeout(4500)
  await p.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())
  await p.goto(base+'index.html')
  await p.waitForTimeout(3800)
  const measure=async step=>{
   await p.waitForTimeout(1700)
   await p.screenshot({path:'../build-cache/pan-'+step+'.png'})
   const s=await p.evaluate(()=>{
     const box=e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round)}
     return {pan:[...document.querySelectorAll('[data-local-pan]')].map(box),images:[...document.images].map(e=>[e.getAttribute('src')?.slice(0,35),box(e)]),
      clips:[...document.querySelectorAll('[style*="clip-path: inset"]')].map(e=>[box(e),e.style.clipPath]),text:document.body.innerText.slice(0,160),
      value:document.querySelector('[aria-valuetext]')?.getAttribute('aria-valuetext')}
   })
   results.push({step,...s});console.log(step,s.clips.map(c=>c[1]))
   return s
  }
  const original=await measure('start')
  assert.equal(original.pan.length,1)
  const [x,y,w,h]=original.pan[0]
  async function drag(from,to,dy){
   await p.mouse.move(x+w*from,y+h*.5);await p.mouse.down();await p.mouse.move(x+w*to,y+h*.5+dy,{steps:10});await p.mouse.up()
  }
  await drag(.5,.8,0);const right=await measure('right')
  await drag(.8,.82,65);const vertical=await measure('vertical')
  await drag(.8,.2,0);const left=await measure('left')
  await p.locator('[role=spinbutton]').first().press('ArrowUp')
  const up=await measure('up')
  fs.writeFileSync('../build-cache/pan-results.json',JSON.stringify({results,errors},null,2))
  assert.deepEqual(errors,[])
  const width=state=>Number(state.clips[0][1].match(/100% - ([0-9.]+)px/)[1])
  assert.ok(Math.abs(width(right)-.8*w)<1)
  assert.ok(Math.abs(width(left)-.2*w)<1)
  assert.ok(Math.abs(width(up)-.25*w)<1)
  assert.notDeepEqual(right.clips,original.clips)
  assert.deepEqual(vertical.clips,right.clips)
  assert.notDeepEqual(left.clips,right.clips)
  assert.notDeepEqual(up.clips,left.clips)
  await p.mouse.click(x+w*.8,y+h*.5)
  await p.locator('.full-screen-cover:visible').first().waitFor()
 } finally {console.log('errors',errors.slice(0,3));await b.close()}
})().catch(e=>{console.error(e.message.slice(0,300));process.exitCode=1})
