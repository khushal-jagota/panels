const {chromium}=require('../../.study-tools/node_modules/playwright-core')
const assert=require('node:assert/strict')
const key=process.argv[2]
assert.match(key,/^[a-f0-9]{24}$/)
const url='http://127.0.0.1:48474/runs/'+key+'/'
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await b.newPage({viewport:{width:402,height:874}})
  await p.route('**/*',async r=>{
    if(!r.request().url().startsWith(url))return r.abort()
    if(!r.request().url().endsWith('/preview.js'))return r.continue()
    const response=await r.fetch()
    const js=await response.text()
    // Substitute an unsupported table at the frame boundary. Leave the host and CSP intact.
    const body=js.replace('const fragment=payload.slice(0,split)',"const fragment=btoa('&lt;table&gt;&lt;/table&gt;')")
    assert.notEqual(body,js)
    return r.fulfill({response,body})
  })
  await p.goto(url+'index.html')
  await p.waitForFunction(()=>document.body.dataset.route==='failed',null,{timeout:20000})
  const notice=p.getByText(/Unsupported in preview.*Page did not load/i).first()
  await notice.waitFor({state:'visible',timeout:5000})
  assert.equal(await p.locator('iframe:visible').count(),0)
  await p.screenshot({path:'../build-cache/unsupported-card.png'})
  console.log('The local frame rejected the unsupported table and marked its place in Chat.')
 }finally{await b.close()}
})().catch(err=>{console.error(err.message.slice(0,220));process.exitCode=1})
