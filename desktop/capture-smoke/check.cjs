const {app, BrowserWindow, dialog, globalShortcut, desktopCapturer, systemPreferences, nativeImage} = require('electron');
const {join, resolve} = require('node:path');
const {writeFileSync, mkdirSync} = require('node:fs');
const {execFileSync,spawn} = require('node:child_process');
const assert = require('node:assert/strict');
const {once} = require('node:events');
const wait = require('node:timers/promises').setTimeout;
const fixture = process.argv.at(-1);
const binary = join(fixture,'windows');
const helper = join(fixture,'Helpers/front-window');
const key = 'Alt+Shift+S';
const {installCapture,captureMenuItem} = require('../build/capture');
const scheme = require('../build/app_scheme');
scheme.registerAppScheme();
app.setPath('userData',join(fixture,'data'));
Object.defineProperty(process,'resourcesPath',{value:join(fixture,'Resources')});
let native, invoke;
const register = globalShortcut.register.bind(globalShortcut);
globalShortcut.register = (keys,cb) => { invoke=cb; return register(keys,cb); };
let error;
dialog.showMessageBox = async options => {
  error=options.message;
  console.log('SMOKE dialog',error);
  return {response:0};
};
function front(){
  try {return JSON.parse(execFileSync(helper,[],{encoding:'utf8'})).id;}
  catch {return null;}
}
async function until(label,fn){
  const deadline=Date.now()+10000;
  while(Date.now()<deadline){
    const value=await fn();
    if(value) return value;
    await wait(100);
  }
  throw Error('Timed out waiting for '+label);
}
const js=(win,code)=>win.webContents.executeJavaScript(code);
function click(win,x,y){
  for(const type of ['mouseMove','mouseDown','mouseUp'])
    win.webContents.sendInputEvent({type,x,y,button:'left',clickCount:1});
}
function press(win,keyCode){
  for(const type of ['keyDown','keyUp']) win.webContents.sendInputEvent({type,keyCode});
}
const panel=()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL()==='panels://capture/');
const state=()=>execFileSync(binary,['probe'],{encoding:'utf8'}).trim();
function pixels(png) {
  const img=nativeImage.createFromDataURL(png), b=img.toBitmap();
  let green=0,magenta=0;
  for(let i=0;i<b.length;i+=4){
    if(b[i+1]>175 && b[i]<90 && b[i+2]<90) green++;
    if(b[i+1]<90 && b[i]>175 && b[i+2]>175) magenta++;
  }
  console.log('SMOKE pixels',img.getSize(),{green,magenta});
  assert.equal(magenta,0);
  assert.ok(green>b.length/8);
}
async function run(){
  console.log('SMOKE screen permission',systemPreferences.getMediaAccessStatus('screen'));
  mkdirSync(join(fixture,'web/dist'),{recursive:true});
  writeFileSync(join(fixture,'web/dist/index.html'),`<!doctype html>
    <body style="margin:0;background:#f0f"><button data-point-preview style="width:160px;height:60px">Point at preview</button>
    <div style="background:lime;height:220px;width:500px"></div><textarea>Draft</textarea>
    <script>
    window.preview=async()=>window.png=await panels.capturePreview({x:0,y:60,width:500,height:220});
    document.querySelector('button').onclick=preview;
    panels.onCapture(async r=>{
      if(r.kind==='point'){await preview();return null}
      if(r.kind==='workers')return [{id:'sales',title:'Sales',conversation:'one',manager:'Test'}];
      if(r.kind==='send'){window.sent=r.send;return {status:'sent'}}
      return null;
    });
    </script>`);
  scheme.selectScreenPresentation({root:fixture,appSha:null,serverUpdate:false,screenRecovery:null});
  scheme.handleAppScheme({compare:async()=>'away',lost(){}});
  const home=new BrowserWindow({width:710,height:540,webPreferences:{
    preload:resolve(__dirname,'../build/preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  const get=code=>js(home,code);
  await home.loadURL('panels://app/');
  app.focus({steal:true});
  home.focus();
  await until('home focus',()=>home.isFocused());
  assert.equal(state(),'free');
  installCapture(()=>home);
  assert(globalShortcut.isRegistered(key));
  console.log('SMOKE exclusive probe during registration',state());
  assert(globalShortcut.isRegistered(key));
  captureMenuItem().click({checked:false});
  assert.equal(state(),'free');
  assert(!globalShortcut.isRegistered(key));
  await wait(400);
  click(home,45,30);
  pixels(await until('Add menu',()=>get('window.png')));
  captureMenuItem().click({checked:true});
  console.log('SMOKE exclusive probe during registration',state());
  assert(globalShortcut.isRegistered(key));
  await get('window.png=null');
  invoke();
  pixels(await until('shortcut',()=>get('window.png')));
  console.log('SMOKE PASS key registration, release, recapture, Preview crop');
  native=spawn(binary,[],{stdio:['pipe','pipe','inherit']});
  const id=Number((await once(native.stdout,'data'))[0].toString().trim());
  assert(id>0);
  await until('native front window',()=>front()===id && !home.isFocused());
  console.log('SMOKE PASS front helper matches second window',id);
  let received=false;
  native.stdout.on('data',data=>{if(data.toString().includes('received'))received=true});
  const post=()=>execFileSync(binary,['press'],{encoding:'utf8'}).trim()==='posted';
  captureMenuItem().click({checked:false});
  const canPost=post();
  if(canPost)await wait(800);
  console.log('SMOKE OS key posted',canPost,'received in other app after release',received);
  captureMenuItem().click({checked:true});
  const exclusive=state();
  console.log('SMOKE exclusive reservation while enabled',exclusive);
  const sources=desktopCapturer.getSources.bind(desktopCapturer);
  const status=systemPreferences.getMediaAccessStatus.bind(systemPreferences);
  desktopCapturer.getSources=async()=>{throw Error('denied')};
  systemPreferences.getMediaAccessStatus=()=> 'denied';
  invoke();
  await until('refusal',()=>error);
  assert.match(error,/Screen Recording/);
  assert(!panel() && !(await get('window.sent')));
  console.log('SMOKE PASS simulated denial, no panel or send');
  error=null;
  systemPreferences.getMediaAccessStatus=status;
  let real=false;
  desktopCapturer.getSources=async options=>{
    const all=await sources(options);
    const match=all.find(w=>w.id.split(':')[1]===String(id));
    console.log('SMOKE native source',!!match,match?.thumbnail.getSize(),'permission',status('screen'));
    if(match && !match.thumbnail.isEmpty()) real=true;
    return all;
  };
  for(const action of ['Escape','Send']){
    await until('active app',()=>front()===id);
    if(received)post();else invoke();
    await until('capture',()=>error||panel());
    if(error && !real){
      console.log('SMOKE native unavailable, testing focus only with synthetic pixels');
      assert(!panel());
      const thumbnail=nativeImage.createFromDataURL(await get('window.png'));
      desktopCapturer.getSources=async()=>[{id:'window:'+id+':0',thumbnail}];
      error=null;
      invoke();
    }
    const p=await until('panel',()=>panel());
    const read=code=>js(p,code);
    await until('picture',()=>read('document.querySelector(".stage img")?.naturalWidth'));
    console.log('SMOKE panel focused',p.isFocused(),'home focused',home.isFocused());
    assert(p.isFocused());
    pixels(await read('document.querySelector(".stage img").src'));
    const [x,y]=await read('(()=>{const r=document.querySelector(".stage img").getBoundingClientRect();return [Math.round(r.x+r.width*.6),Math.round(r.y+r.height*.5)]})()');
    click(p,x,y);
    await until('note',()=>read('document.activeElement.tagName==="TEXTAREA"'));
    if(action==='Escape'){
      await read('document.querySelector(".scope button:last-child").click()');
      await until('crop',()=>read('document.querySelector(".result").naturalWidth>0 && document.querySelector(".result").naturalWidth<document.querySelector(".stage img").naturalWidth'));
      await read('document.querySelector(".peek").click()');
      await until('inspection',()=>read('!!document.querySelector(".inspect")'));
      press(p,'Escape');
    }else{
      await p.webContents.insertText('Check this');
      press(p,'Tab');
      await until('picker',()=>read('!!document.querySelector(".capture-workers")'));
      press(p,'Enter');
      await until('recipient',()=>read('!!document.querySelector(".chat-send.on")'));
      const png=await read('document.querySelector(".result").src');
      press(p,'Enter');
      await until('receipt',()=>read('document.querySelector(".receipt")?.textContent==="Sent to Sales"'));
      assert(await get('sent.worker.id==="sales" && sent.note==="Check this"'));
      assert((await get('sent.png'))===png);
      pixels(png);
    }
    await until('closed',()=>p.isDestroyed());
    await until('focus after '+action,()=>front()===id && !home.isFocused());
    assert(await get('document.querySelector("textarea").value==="Draft"'));
    if(action==='Escape')assert(!(await get('window.sent')));
    console.log('SMOKE PASS focus and draft after',action,'external pixels',real);
  }
  assert(real,'No native window pixels');
  assert(exclusive==='taken'||received,'Independent key check unavailable');
  console.log('SMOKE PASS real window capture');
}
function end(code){native?.stdin.end();app.exit(code)}
setTimeout(()=>{console.error('SMOKE TIMEOUT');end(1)},85000);
app.whenReady().then(run).then(()=>end(0),e=>{console.error('SMOKE FAILURE',e.stack);end(1)});
