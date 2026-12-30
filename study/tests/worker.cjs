const {chromium}=require('../../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),assert=require('node:assert/strict')
const [key,label]=process.argv.slice(2)
assert.match(key,/^[a-f0-9]{24}$/)
assert.match(label,/^\w+$/)
const url='http://127.0.0.1:48474/runs/'+key+'/'
const out='../build-cache/'+label
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await b.newPage({viewport:{width:402,height:874},locale:'en-GB'})
  p.setDefaultTimeout(7500)
  const errors=[]
  p.on('pageerror',e=>errors.push(e.message.slice(0,180)))
  await p.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort())
  await p.goto(url+'index.html')
  await p.waitForFunction(()=>document.body.dataset.route==='ready')
  await p.waitForTimeout(1400)
  const body=p.locator('body')
  const before=await body.innerText()
  assert.match(before,/Print\s+Code\s+Files\s+1/)
  await p.screenshot({path:out+'-initial.png'})
  const code=p.getByText('Code',{exact:true}).last()
  await code.click()
  await p.getByText('1 file not pushed',{exact:true}).waitFor()
  await p.waitForTimeout(600)
  const after=await body.innerText()
  await p.screenshot({path:out+'-open.png'})
  assert.match(after,/Code\s+Lake studio\s+1 file not pushed\s+Files\s+1/)
  await code.click()
  await p.getByText('1 file not pushed',{exact:true}).waitFor({state:'hidden'})
  assert.deepEqual(errors,[])
  const result={before,after,errors}
  fs.writeFileSync(out+'.json',JSON.stringify(result,null,2))
  console.log(result)
 }finally{await b.close()}
})().catch(err=>{console.error(err.message.slice(0,280));process.exitCode=1})
