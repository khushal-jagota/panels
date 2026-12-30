// Bundle the same Felt painter and token palette as our web client.
const fs=require('node:fs'),path=require('node:path')
const out=path.resolve('../build-cache/browser'),source=path.resolve('web/src/lib/avatars')
const names=fs.readdirSync(source+'/felt').filter(n=>n.endsWith('.felt'))
const files=Object.fromEntries(names.map(name=>['./felt/'+name,name]))
const entry=fs.readFileSync(source+'/felt.ts','utf8')
  .replace(/const sources = import.meta.glob.*;/,'const sources = '+JSON.stringify(files)+';')
  .replace('"./oklab"',JSON.stringify(source+'/oklab'))
  .replace('"../../../../server/managers/logic/avatar"',JSON.stringify(path.resolve('server/managers/logic/avatar')))
const tokens=fs.readFileSync('assets/tokens.css','utf8').split('\n').filter(l=>/^\s*--(colour-|felt-|media-overlay-text:)/.test(l))
fs.writeFileSync(out+'/felt.css',':root{'+tokens.join('\n')+'}')
fs.writeFileSync(out+'/felt.ts',entry+`
const renditions=new Map()
async function portrait(key) {
  const [char,eye,colour,role,sz]=key.split('-')
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=canvasPixels(+sz)
  await loadFelt(+char)
  if(!paintFelt(canvas,+sz,role,{character:+char,eyes:+eye,colour:+colour}))throw Error()
  return canvas.toDataURL()
}
function repaint(){
  for(const image of document.querySelectorAll('img[src^="avatar.png?"]')){
    const key=image.getAttribute('src').split('?')[1]
    if(!renditions.has(key))renditions.set(key,portrait(key))
    renditions.get(key).then(url=>{
      if(image.getAttribute('src')==='avatar.png?'+key)image.src=url
    }).catch(()=>{image.alt='⚠ Avatar unavailable';image.removeAttribute('src')})
  }
}
new MutationObserver(repaint).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['src']})
repaint()`)
require('node:child_process').execFileSync('bun',['build',out+'/felt.ts','--outfile',out+'/felt.js','--target','browser','--format','iife'])
