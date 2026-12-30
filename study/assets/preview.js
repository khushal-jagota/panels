// Expose the same string as systemCopyText, including the full server URL.
function notice(text) {
  let output=document.querySelector('#feedback')
  if(!output){
    output=document.createElement('output')
    output.id='feedback'
    document.body.append(output)
  }
  output.textContent=text
  clearTimeout(output.timer)
  output.timer=setTimeout(()=>output.remove(),3500)
}
document.addEventListener('contextmenu',async event=>{
  const target=event.target.closest('[data-a11y-hint^="Copy • "]')
  if(!target||getSelection().toString())return
  event.preventDefault()
  const text=target.dataset.a11yHint.slice('Copy • '.length)
  try {
    await navigator.clipboard.writeText(text)
    notice('Copied '+text)
  } catch {
    notice('Copy unavailable. Select text in the browser.')
  }
})
const components=globalThis.SwiftUIWebDOMComponents ??= {
  queue:[],define(name,factory){this.queue.push([name,factory])}
}
components.define('sealed-document',()=>({
  mount(host,root,emit,state){
    const page=document.createElement('iframe')
    page.title='Sealed document'
    page.sandbox='allow-scripts allow-forms'
    page.referrerPolicy='no-referrer'
    page.style.cssText='border:0;width:100%;height:100%'
    page.srcdoc=sealed(state)
    root.append(page)
    return page
  },
  update(page,state){page.srcdoc=sealed(state)},
  dispose(page){page.remove()}
}))
function sealed(html){
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"><style>body{font:17px system-ui}</style>${html}`
}

// Original 24-unit paths for symbol names absent from the bundled Lucide map.
const symbols={
 'circle.lefthalf.filled':'M12 2a10 10 0 1 1 0 20a10 10 0 0 1 0-20 M12 2v20a10 10 0 0 1 0-20',
 'square.3.layers.3d':'M2 7l10-6 10 6-10 6zM6 10l-4 3 10 6 10-6-4-3M5 16l-3 2 10 5 10-5-3-2',
 archivebox:'M2 3h20v4H2zM4 7v14h16V7M9 11h6',
 powerplug:'M1 12h6l4-5h7v10h-7l-4-5M18 10h5m-5 4h5',
 desktopcomputer:'M1 3h22v14H1zM8 21h8m-4-4v4',
 terminal:'M2 4h20v16H2zM6 8l4 4-4 4m6 0h5',
 'arrow.down.app':'M3 9v12h18V9M12 2v13m-5-5 5 5 5-5',
 'network.slash':'M2 2l20 20M5 14a10 10 0 0 1 14 0M2 10a14 14 0 0 1 20 0M9 18q3-3 6 0m-3 2v1',
 'arrow.right.to.line':'M2 12h16m-7-7 7 7-7 7M22 3v18',
 'arrow.up.right':'M4 20 20 4M5 4h15v15',
 bold:'M7 3h6a4.5 4.5 0 0 1 0 9H7zm0 9h7a4.5 4.5 0 0 1 0 9H7z',
 mic:'M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0zM5 11a7 7 0 1 0 14 0M12 18v4m-4 0h8',
 'arrow.turn.down.right':'M4 3v8q0 4 4 4h13m-6-6 6 6-6 6',
 hourglass:'M5 2h14c0 7-3 7-7 10-4 3-7 3-7 10h14c0-7-3-7-7-10-4-3-7-3-7-10z',
 'slash.circle':'M12 2a10 10 0 1 1 0 20a10 10 0 0 1 0-20M5 5l14 14',
 'iphone.slash':'M6 3q0-2 2-2h8q2 0 2 2v12M6 8v13h12M2 2l20 20'
}
const header=document.createElement('header')
header.id='phone-header'
header.innerHTML='<div class="status" aria-hidden="true"><b>09:41</b><svg width="86" height="16" viewBox="0 0 86 16"><path d="M1 13h20" stroke="#bbb" stroke-width="3" stroke-dasharray="3"/><path d="M29 5q8-7 16 0M32 8q5-4 10 0M35 11q2-2 4 0" fill="none" stroke="currentColor" stroke-width="2.6"/><rect x="57" y="1" width="26" height="14" rx="4" fill="#33c55b"/><path d="M72 0l-7 9h4l-2 7 8-10h-5z" fill="white"/></svg></div><button aria-label="Back"><svg width="22" height="22" viewBox="0 0 22 22"><path d="M14 3l-8 8 8 8" stroke="currentColor" stroke-width="2.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg></button><h1></h1>'
header.querySelector('button').onclick=()=>history.back()
document.body.append(header)
function refresh(){
  const nav=document.querySelector('#embedded-app-root>main')
  if(!nav)return
  const sheet=nav.querySelector('.sheet-panel main')
  const title=nav.dataset.navigationTitle||''
  const heading=header.querySelector('h1')
  if(heading.textContent!==title)heading.textContent=title
  header.querySelector('button').hidden=!(+nav.dataset.navigationDepth)
  header.classList.toggle('sheet-open',!!sheet)
  if(sheet){
    let h=header.querySelector('h2')
    if(!h){h=document.createElement('h2');header.append(h)}
    if(h.textContent!==sheet.dataset.navigationTitle)h.textContent=sheet.dataset.navigationTitle
  }
  for(const node of nav.querySelectorAll('[data-lucide-fallback="true"]')){
    const name=node.dataset.symbol
    if(!node.querySelector('svg')&&Object.hasOwn(symbols,name)){
      node.innerHTML='<svg viewBox="0 0 24 24" width="100%" height="100%" stroke="currentColor" fill="'+(name==='circle.lefthalf.filled'?'currentColor':'none')+'" fill-rule="evenodd" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="'+symbols[name]+'"/></svg>'
    }else if(!node.querySelector('svg')&&!node.classList.contains('missing')){
      node.classList.add('missing')
      node.textContent='⚠'
      node.title='Unsupported symbol '+name
    }
  }
}
new MutationObserver(refresh).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-navigation-title','data-navigation-depth','data-lucide-fallback']})
refresh()
function displayDraft(input,payload){
  const at=payload.indexOf('\n')
  if(at<0)return
  input.setAttribute('aria-label',payload.slice(0,at))
  const value=payload.slice(at+1)
  if(input.value!==value&&!input.composing)input.value=value
  input.style.height='20px'
  input.style.height=Math.min(100,input.scrollHeight)+'px'
}
components.define('text-editor',()=>({
  mount(host,root,emit,state){
    host.style.cssText='display:block;width:100%;min-height:20px;position:relative;z-index:3'
    const input=document.createElement('textarea')
    input.style.cssText='font:15px/20px -apple-system,Arial,sans-serif;resize:none;outline:none;border:0;background:transparent;color:#302c24;display:block;padding:0;width:100%;height:20px'
    const send=kind=>emit([kind,input.selectionStart,input.selectionEnd-input.selectionStart,input.value].join('\n'))
    input.onfocus=()=>emit('focus')
    input.onblur=()=>emit('blur')
    input.onselect=()=>send('select')
    input.oncompositionstart=()=>input.composing=true
    input.oncompositionend=()=>{input.composing=false;send('input')}
    input.oninput=()=>{if(!input.composing)send('input')}
    root.append(input)
    displayDraft(input,state)
    return input
  },
  update:displayDraft,dispose(input){input.remove()}
}))
components.define('no-layout',()=>({mount(){return {}},update(){}}))
components.define('zoom-picture',()=>({
  mount(host,root,emit,state){
    host.style.cssText='display:block;width:100%;height:100%;overflow:auto;background:#0b0b0b;touch-action:pan-x pan-y pinch-zoom'
    const img=document.createElement('img')
    img.alt='Lake poster'
    img.src=state
    img.style.cssText='display:block;width:100%;height:100%;object-fit:contain'
    img.ondblclick=e=>{
      const w=host.clientWidth,h=host.clientHeight
      emit([e.offsetX,e.offsetY,w,h].join(','))
      const factor=img.clientWidth>w?1:2.5
      img.style.width=img.style.height=(factor*100)+'%'
      host.scrollTo(e.offsetX*factor-w/2,e.offsetY*factor-h/2)
    }
    root.append(img)
    return img
  },
  update(img,state){if(img.getAttribute('src')!==state)img.src=state},
  dispose(img){img.remove()}
}))
function ringStyle(ring,value){
  const [width,duration]=value.split(',').map(Number)
  ring.style.cssText='display:block;width:100%;height:100%;box-sizing:border-box;border-radius:50%;border:'+width+'px solid #83796d55;border-top-color:currentColor'
  for(const a of ring.getAnimations())a.cancel()
  if(duration)ring.animate([{transform:'rotate(0)'},{transform:'rotate(360deg)'}],{duration:duration*1000,iterations:Infinity})
}
components.define('ring',()=>({
  mount(host,root,emit,state){const ring=document.createElement('i');root.append(ring);ringStyle(ring,state);return ring},
  update:ringStyle,dispose(ring){ring.remove()}
}))

// Refresh only when the Swift driver has atomically replaced the linked module.
const progress=document.createElement('output')
progress.id='checks'
progress.setAttribute('role','status')
document.body.append(progress)
let checking=false
async function syncBuild(){
  if(checking)return
  checking=true
  try{
    const response=await fetch('status.json',{cache:'no-store'})
    if(!response.ok)throw Error('Build status unavailable')
    const {phase,build,error}=await response.json()
    const old=document.querySelector('meta[name=build]').content
    if(old!==build){
      const nav=document.querySelector('#embedded-app-root>main')
      if(nav)sessionStorage.setItem('resume',nav.dataset.navigationTitle||'Review')
      location.replace('/')
      return
    }
    progress.dataset.phase=phase
    progress.textContent=phase==='failed'?'⚠ Swift check failed • '+error:phase==='building'?'Building • last working screen':phase==='checking'?'Checking new build…':''
  }catch(e){progress.textContent='⚠ Build status unavailable'}
  finally{checking=false}
}
const resume=sessionStorage.getItem('resume')
if(resume){
  sessionStorage.removeItem('resume')
  const go=()=>{
    const links=document.querySelectorAll('.navigation-root .navigation-link')
    if(!links.length)return requestAnimationFrame(go)
    const link=[...links].find(n=>n.textContent.trim()===resume)
    if(link)link.click()
  }
  requestAnimationFrame(go)
}
syncBuild()
setInterval(syncBuild,300)
document.addEventListener('click',event=>{
  if(event.target.closest('[aria-label="Open iOS Settings"]')){
    event.preventDefault()
    event.stopImmediatePropagation()
    notice('⚠ iOS Settings needs an iPhone. No permission changed.')
  }
},true)
