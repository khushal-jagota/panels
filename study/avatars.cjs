// Pre-render our own app artwork as static images for the local data set.
const {chromium}=require('../.study-tools/node_modules/playwright-core')
const fs=require('node:fs'),path=require('node:path')
const out=path.resolve('../build-cache/browser')
const source=path.resolve('web/src/lib/avatars')
const entry=fs.readFileSync(source+'/felt.ts','utf8')
  .replace(/const sources = import.meta.glob.*;/,'const sources = {"./felt/wizard.felt":"data:application/octet-stream;base64,'+fs.readFileSync(source+'/felt/wizard.felt').toString('base64')+'"};')
  .replace('"./oklab"',JSON.stringify(source+'/oklab'))
  .replace('"../../../../server/managers/logic/avatar"',JSON.stringify(path.resolve('server/managers/logic/avatar')))
fs.writeFileSync(out+'/avatar.ts',entry+'\nwindow.draw=async()=>{await loadFelt(0);const canvas=document.createElement("canvas");canvas.width=canvas.height=96;paintFelt(canvas,28,"still",{character:0,colour:13,eyes:0});return canvas.toDataURL()}')
require('node:child_process').execFileSync('bun',['build',out+'/avatar.ts','--outfile',out+'/avatar.js','--target','browser','--format','iife'])
;(async()=>{
 const b=await chromium.launch({executablePath:'/home/vps/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',args:['--disable-dev-shm-usage']})
 try{
 const p=await b.newPage()
 const tokens=fs.readFileSync('assets/tokens.css','utf8').split('\n').filter(l=>/^\s*--(colour-|felt-|media-overlay-text:)/.test(l))
 await p.addStyleTag({content:':root{'+tokens.join('\n')+'}'})
 await p.addScriptTag({path:out+'/avatar.js'})
 fs.writeFileSync(out+'/avatar.png',Buffer.from((await p.evaluate(()=>window.draw())).split(',')[1],'base64'))
 }finally{await b.close()}
})()
