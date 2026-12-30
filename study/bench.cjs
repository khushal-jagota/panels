// Run inside a single limited build unit. Write only to disposable source copies.
const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process')
const dir=path.resolve('../build-cache/browser'),edits=path.join(dir,'sample-edits')
const status=()=>JSON.parse(fs.readFileSync(dir+'/status.json'))
const first='SettingsPlaces.swift',second='SettingsRows.swift'
const originals=Object.fromEntries([first,second].map(name=>[name,fs.readFileSync('ios/Panels/Features/More/'+(name===first?'':'Settings/')+name,'utf8')]))
const changes=[
 ['Text',first,'"Appearance"','"Preferences"','Preferences'],
 ['Detail',first,'"Connected"','"Online"','Online, demo.example.org'],
 ['Color',second,'var titleColor = RegularStaffTheme.text','var titleColor = RegularStaffTheme.accent','rgb(71, 97, 160)'],
 ['Spacing',second,'HStack(spacing: RegularStaffTheme.Space.md)','HStack(spacing: 21)','21px'],
 ['New row',first,'            place("Notifications"','            place("Quick tasks", symbol: "clock", route: .settingsPage(.workerTypes))\n            place("Notifications"','Quick tasks'],
 ['New state',first,'    @State private var showingServer = false','    @State private var showingServer = false\n    @State private var expanded = true','Extra settings'],
 ['Icon',first,'"circle.lefthalf.filled"','"terminal"','terminal'],
 ['Color again',second,'var titleColor = RegularStaffTheme.accent','var titleColor = RegularStaffTheme.error','red'],
 ['Layout',second,'spacing: 21','spacing: 7','7px'],
 ['Order',first,'            place("Quick tasks"','            place("My devices", symbol: "iphone", route: .devices)\n            place("Quick tasks"','My devices']
]
const results=[]
const output=process.argv[2];if(!output||fs.existsSync(output))throw Error('Use a new measurements file')
async function main(){
 fs.mkdirSync(edits,{recursive:true})
 for(const name of Object.keys(originals))fs.writeFileSync(edits+'/'+name,originals[name])
 const browser=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',args:['--disable-dev-shm-usage']})
 const driver=spawn('python3',['study/watch.py','--pipe',edits],{stdio:['pipe','pipe','inherit']})
 try{
 await new Promise((resolve,reject)=>{
  driver.once('exit',()=>reject(Error("Driver not ready")))
  require('node:readline').createInterface({input:driver.stdout}).on('line',line=>{
   if(line.startsWith('Watching'))resolve()
  })
 })
 const p=await browser.newPage({viewport:{width:402,height:874}})
 p.on('pageerror',e=>console.log(e.message.slice(0,120)))
 await p.goto('http://127.0.0.1:48474/')
 await p.getByText('Settings',{exact:true}).first().click()
 await p.waitForTimeout(600)
 async function save(file,code,expect,kind){
   const previous=status().build
   const start=Date.now()
   fs.writeFileSync(edits+'/'+file,code)
   while(status().build===previous){
     if(status().phase==='failed'||Date.now()-start>180000)throw Error(JSON.stringify(status()))
     await p.waitForTimeout(45)
   }
   const id=status().build
   const published=Number(BigInt(id)/1000000n)
   const log=fs.readFileSync(dir+'/quick-link.log','utf8')
   const time=key=>Math.round(Number(log.split(key+' ').pop().split(/\s/)[0])*1000)
   const compiler=time('Compiler start'),objects=time('Objects ready'),linked=time('Linked')
   const built=fs.readdirSync(dir+'/objects').filter(f=>f.endsWith('.o')&&fs.statSync(dir+'/objects/'+f).mtimeMs>start)

   await p.waitForFunction(({id,expect,kind})=>{
     if(document.querySelector('meta[name=build]')?.content!==id)return false
     const root=document.querySelector('[data-navigation-title=Settings] .navigation-destination')
     if(!root||root.getBoundingClientRect().x>0.5)return false
     const title=[...root.querySelectorAll('span')].find(e=>e.textContent==='Regular Staff server')
     if(!title)return false
     if(kind==='Icon')return root.querySelectorAll('[data-symbol=terminal]').length>=2
     if(kind==='Layout'||kind==='Spacing')return getComputedStyle(title.closest('.hstack')).gap===expect
     if(kind==='Color')return getComputedStyle(title).color===expect
     if(kind==='Color again')return getComputedStyle(title).color!=='rgb(71, 97, 160)'
     return [...root.querySelectorAll('span')].some(s=>s.textContent===expect&&s.getBoundingClientRect().height>0&&s.getBoundingClientRect().top<innerHeight)
   },{id,expect,kind},{timeout:32000}).catch(async e=>{console.log(kind,await p.locator('body').innerText().then(s=>s.slice(0,255)));throw e})
   const seen=await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(Date.now())))))
   while(status().phase==='checking'&&Date.now()-start<240000)await p.waitForTimeout(120)
   const result=status()
   if(result.phase!=='checked')throw Error(JSON.stringify(result))
   const measures={prepare:compiler-start,compile:objects-compiler,link:linked-objects,publish:published-linked,load:seen-published,objects:built}
   console.log(kind,seen-start,result.at-start,JSON.stringify(measures))
   return {...measures,kind,seen:seen-start,checked:result.at-start,bytes:fs.statSync(dir+'/build/browser/Regular/app.wasm').size}
 }
 const source={...originals}
 for(const [kind,file,from,to,expect] of changes){
   if(process.argv[3]&&!process.argv.slice(3).includes(kind))continue
   if(!source[file].includes(from))throw Error(from)
   source[file]=source[file].replace(from,to)
   if(kind==='New state')source[file]=source[file].replace('            updatesRow','            updatesRow\n            if expanded { Button("Extra settings") { expanded.toggle() } }')
   results.push(await save(file,source[file],expect,kind))
   fs.writeFileSync(output,JSON.stringify(results,null,2))
 }
 }finally{
   driver.stdin.end()
   if(driver.exitCode==null)await new Promise(resolve=>driver.once('exit',resolve))
   await browser.close()
   const restored=require('node:child_process').spawnSync('python3',['study/watch.py','--once'],{stdio:'inherit'})
   if(restored.status!==0)throw Error('Restoring baseline failed')
 }
}
main().catch(e=>{console.error(e.message.slice(0,320));process.exitCode=1})
