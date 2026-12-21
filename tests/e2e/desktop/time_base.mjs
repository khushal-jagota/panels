/** Timing variant of signed_update_proof.ts, with a real installed Mac home. */
import assert from 'node:assert/strict';
import { execFileSync as exec, spawn } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer,request } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
assert.equal(process.platform,'darwin')
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const [root,port,sha]=process.argv.slice(2)
assert.ok(root.startsWith(process.env.RUNNER_TEMP) && +port!==8767)
const origin='http://127.0.0.1:'+port, evidence=join(root,'evidence')
const bundle='/Applications/Panels.app', executable=join(bundle,'Contents/MacOS/Panels')
const data=join(homedir(),'Library/Application Support/Panels')
const a='0.0.4158',c='0.0.4212',zip='Panels-mac-arm64.zip'
const log=(...args)=>{const s=Date.now()+' '+args.join(' ');console.log(s);appendFileSync(join(evidence,'times.log'),s+'\n')}
const wait=async(f,label,ms=120000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await f())return;await delay(150)}throw Error('timeout '+label)}
const listen=s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',()=>resolve(s.address().port))})
const check=b=>exec('/usr/sbin/spctl',['--assess','--type','execute','-vv',b])
const version=()=>exec('/usr/bin/plutil',['-extract','CFBundleShortVersionString','raw','-o','-',join(bundle,'Contents/Info.plist')],{encoding:'utf8'}).trim()
const pids=()=>exec('/bin/ps',['-axo','pid=,command='],{encoding:'utf8'}).split('\n').map(s=>s.trim().match(/^(\d+)\s+(.*)$/)).filter(m=>m&&(m[2]===executable||m[2].startsWith(executable+' '))).map(m=>Number(m[1]))
assert(!existsSync(bundle)&&!existsSync(data)&&!pids().length)
for(const v of [c,a]){
 const dest=v===a?'/Applications':join(root,'check')
 mkdirSync(dest,{recursive:true})
 exec('/usr/bin/ditto',['-x','-k',join(root,v,zip),dest])
 check(join(dest,'Panels.app'));log('Gatekeeper accepted',v)
}
assert.equal(version(),a)
let current,posts=0,app,monitor=true,firstNew,appOutput='',verified=false,confirmed=false
const versions=new Set()
function observe(req){
 const client=JSON.parse(req.headers['x-panels-client']||'{}')
 const path=req.url.split('?')[0]
 if(!versions.has(client.version)&&client.version){
  versions.add(client.version);log('app request',client.version,path)
  if(client.version===c) firstNew=Date.now()
 }
 if(client.version===c&&(!firstNew||Date.now()-firstNew<12000))log('new client',path)
 if(path==='/api/updates/install'){posts++;log('install request',posts)}
 if(path==='/api/updates')log('Mac status read',client.version)
}
// Preserve the HTTP and socket traffic. The loopback relay only timestamps it.
const relay=createServer((req,res)=>{
 observe(req)
 const upstream=request(origin+req.url,{method:req.method,headers:req.headers},reply=>{
  res.writeHead(reply.statusCode,reply.headers);reply.pipe(res)
 })
 upstream.on('error',()=>res.destroy());res.on('close',()=>upstream.destroy());req.pipe(upstream)
})
relay.on('upgrade',(req,client,head)=>{
 observe(req)
 const upstream=request(origin+req.url,{method:req.method,headers:req.headers})
 upstream.on('upgrade',(reply,socket,buffered)=>{
  client.write('HTTP/1.1 101 Switching Protocols\r\n'+reply.rawHeaders.reduce((out,part,i)=>out+part+(i%2?'\r\n':': '),'')+'\r\n')
  if(buffered.length)client.write(buffered)
  if(head.length)socket.write(head)
  client.pipe(socket).pipe(client)
  socket.on('error',()=>client.destroy());socket.once('close',()=>client.destroy());client.once('close',()=>socket.destroy())
 })
 upstream.on('response',reply=>{reply.resume();client.destroy()});upstream.on('error',()=>client.destroy());client.on('error',()=>upstream.destroy());upstream.end()
})
// The released Electron reader uses fixed catalog hostnames. Scope the two mappings
// and trust for the disposable catalog key to this fresh browser process.
const cert=readFileSync(join(root,'feed/cert.pem'))
const fingerprint=createHash('sha256').update(new X509Certificate(cert).publicKey.export({type:'spki',format:'der'})).digest('base64')
const catalog=httpsServer({cert,key:readFileSync(join(root,'feed/key.pem'))},(req,res)=>{
 const path=req.url.split('?')[0];log('desktop feed',path)
 const tag='desktop-v'+c
 if(path==='/repositories/1308911820/releases'){
  res.setHeader('content-type','application/json')
  return res.end(JSON.stringify([{draft:false,prerelease:false,tag_name:tag,html_url:'https://github.com/khushal-jagota/panels/releases/tag/'+tag}]))
 }
 const name=path.split('/').pop()
 if(![zip,'latest-mac.yml'].includes(name)){res.writeHead(404).end();return}
 const file=join(root,c,name)
 res.writeHead(200,{'Content-Length':statSync(file).size,'Content-Type':name===zip?'application/zip':'text/yaml'})
 res.once('finish',()=>log('desktop sent',name));createReadStream(file).pipe(res)
})
const target=await listen(relay),feed=await listen(catalog)
const read=async()=>{try{const r=await fetch(origin+'/api/updates',{signal:AbortSignal.timeout(2000)});if(r.ok)return await r.json()}catch{}}
function releasesSafe(){return join(root,'installed/machine/data/updates')}
async function track(){
 let last=''
 while(monitor){
  current=await read()
  const status=JSON.stringify([current?.state,current?.writes_admitted,current?.attempt?.state,current?.machines.map(x=>[x.name,x.present,x.state,!!x.target_build_id&&x.build_id===x.target_build_id])])
  if(existsSync(releasesSafe()+'/selection.json')&&!existsSync(join(evidence,'selection.txt'))){log('supervisor selection');writeFileSync(join(evidence,'selection.txt'),String(Date.now()))}
  if(last!==status){log('home',status);last=status}
  await delay(150)
 }
}
const watch=track()
const updated=()=>current?.app_sha===sha&&current.attempt?.state==='done'&&current.writes_admitted&&current.machines.some(x=>x.target_build_id&&x.attempt_id===current.attempt.attempt_id&&x.build_id===x.target_build_id&&x.present&&x.state==='current')
const releases=join(root,'installed/machine/data/updates/releases')
let page
try{
 await wait(()=>current?.available?.app_sha===sha&&current.available_machines.some(x=>x.present&&x.changed),'home offer',360000)
 log('home ready with offer')
 await wait(()=>existsSync(releases)&&readdirSync(releases).some(n=>n.startsWith(sha+'-')),'executor prefetch',120000).catch(e=>log(e))
 log('machine before press',JSON.stringify(current?.available_machines?.map(x=>[x.name,x.present,x.state,x.changed])))
 mkdirSync(data,{recursive:true});writeFileSync(join(data,'server.json'),JSON.stringify({address:'http://127.0.0.1:'+target}))
 const args=['--remote-debugging-port=18770','--use-mock-keychain','--password-store=basic','--mute-audio','-ApplePersistenceIgnoreState','YES',
  '--host-resolver-rules=MAP api.github.com 127.0.0.1:'+feed+', MAP github.com 127.0.0.1:'+feed,'--ignore-certificate-errors-spki-list='+fingerprint]
 check(bundle)
 app=spawn(executable,args);log('app launched',app.pid)
 for(const stream of [app.stdout,app.stderr])stream.on('data',d=>{
  appOutput+=d
  if(!verified&&appOutput.includes('verified '+c)){verified=true;log('verified',c)}
  if(/Desktop update|update for version|[Ee]rror/.test(String(d)))log(String(d).trim().slice(0,600))
 })
 app.on('exit',(code,sig)=>log('old app exit',code,sig))
 try{
  await wait(()=>fetch('http://127.0.0.1:18770/json/version').then(r=>r.ok,()=>false),'app debugger',40000)
  const browser=await chromium.connectOverCDP('http://127.0.0.1:18770')
  const context=browser.contexts()[0]
  page=context.pages()[0]??await context.waitForEvent('page')
  await wait(()=>verified,'app package check',75000).catch(e=>log(e))
  const card=page.getByRole('button',{name:/^Update (Panels|Personnel)$/})
  await card.first().click({timeout:30000})
  await wait(async()=>{
    for(const candidate of context.pages()){
      if(await candidate.getByRole('dialog').getByRole('button',{name:'Update',exact:true}).isVisible().catch(()=>false)){page=candidate;return true}
    }
    return false
  },'bundled update confirmation',50000)
  const button=page.getByRole('dialog').getByRole('button',{name:'Update',exact:true})
  await button.click({trial:true,timeout:45000})
  await page.screenshot({path:join(evidence,'confirm.png'),timeout:3000}).catch(()=>{})
  await page.evaluate(()=>document.addEventListener('click',()=>console.log('CONFIRM '+Date.now()),{capture:true,once:true}))
  page.on('console',m=>{if(m.text().startsWith('CONFIRM '))log(m.text())})
  log('confirm click');await button.click();confirmed=true
 }catch(e){
  log('UI issue',String(e).slice(0,450))
  await page?.screenshot({path:join(evidence,'issue.png'),timeout:3000}).catch(()=>{})
  await delay(2500)
  throw e; if(false){
   log('fallback confirmation from owner API')
   const response=await fetch(origin+'/api/updates/install',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({app_sha:sha})})
   assert(response.ok)
  }
 }
 await wait(updated,'actual Mac machine build',330000)
 log('machine current and writes admitted');writeFileSync(join(evidence,'builds.json'),JSON.stringify(current.machines.map(x=>[x.name,x.present,x.build_id,x.target_build_id,x.state])))
 await wait(()=>firstNew,'new app version after restart',125000)
 for(let i=0;i<20;i++){
  const name='relaunch-'+String(i).padStart(2,'0')+'.png'
  try{exec('/usr/sbin/screencapture',['-x',join(evidence,name)]);log(name)}catch(e){log('capture error',e.message);break}
  await delay(400)
 }
 assert.equal(version(),c);check(bundle)
 assert(!readdirSync(data).some(n=>n.startsWith('confirmed-update-')&&n.endsWith('.json')))
 assert.equal(pids().length,1);assert.notEqual(pids()[0],app.pid)
 assert.equal(posts,confirmed?1:0)
 assert(verified&&appOutput.includes('macOS staged '+c))
 log('verified relaunch',version(),pids()[0])
}finally{
 monitor=false;await watch
 if(app)for(const pid of pids()){log('stop private app',pid);process.kill(pid,'SIGTERM')}
 relay.close();relay.closeAllConnections();catalog.close();catalog.closeAllConnections()
}
