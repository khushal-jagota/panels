const {chromium}=require('../../.study-tools/node_modules/playwright-core')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const base='http://127.0.0.1:48474/'
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'})
 try{
  const p=await b.newPage({viewport:{width:1000,height:800}})
  p.setDefaultTimeout(7500)
  await p.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort())
  await p.goto(base+'preview.html')
  const phone=p.frameLocator('iframe[title="Regular Staff app"]')
  await phone.getByText('The Boss',{exact:true}).first().click()
  await phone.locator('[data-testid="conversation-line"]').first().waitFor()
  await p.waitForTimeout(1400)
  for(const [width,height] of [[1000,800],[820,580],[1300,1060],[390,844]]){
   await p.setViewportSize({width,height})
   await p.waitForTimeout(450)
   const frame=await p.locator('.phone iframe').boundingBox()
   const dock=await phone.locator('[data-testid="conversation-line"]').first().boundingBox()
   console.log(width,height,frame,dock)
   assert(frame.x>=-0.1&&frame.x+frame.width<=width+0.1&&frame.y>=-0.1&&frame.y+frame.height<=height+0.1)
   assert(dock.y+dock.height<=height+0.1)
   // An editor that consumes half of the screen still fits the frame.
   // Check its size and its resting position inside the scaled phone.
   const editor=await phone.locator('[data-testid="conversation-input-box"]:visible').first().boundingBox()
   const scale=frame.width/402
   assert(Math.abs(editor.height/scale-48)<2)
   assert(editor.y>=dock.y+dock.height-2)
   assert(editor.y+editor.height<=height+0.1)
   assert(frame.y+frame.height-editor.y-editor.height<34*scale)
   if(width>790){
    assert(Math.abs(frame.width/frame.height-402/874)<0.001)
    assert.equal(await p.locator('aside>p:visible').count(),2)
    assert.equal(await p.locator('details[open]').count(),0)
   }else await p.locator('.info').click()
   await p.getByText('What it cannot show',{exact:true}).click()
   await p.getByText('Chat uses browser scrolling.',{exact:false}).waitFor()
   await p.getByText('What it cannot show',{exact:true}).click()
   if(width<=790)await p.locator('.dismiss').click()
   if(width===1000)await p.screenshot({path:'../build-cache/phone-fit.png'})
  }
 }finally{await b.close()}
})().catch(e=>{console.error(e.message.slice(0,320));process.exitCode=1})
