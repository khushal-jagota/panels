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
    page.setAttribute('sandbox','')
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

// Only the local fixture can be loaded. Never treat a link, message, or draft as HTML.
components.define('closed-page',()=>({
  mount(host,root,emit,key){
    const frame=document.createElement('iframe')
    frame.title='Lake color'
    frame.sandbox='allow-scripts'
    frame.referrerPolicy='no-referrer'
    frame.style.cssText='display:block;width:100%;height:100%;border:0;border-radius:12px;background:transparent'
    const state={frame,emit,key:null}
    root.append(frame)
    installPage(state,key)
    return state
  },
  update(state,key){if(state.key!==key)installPage(state,key)},
  dispose(state){clearTimeout(state.timer);clearTimeout(state.resize);state.port?.close();state.frame.remove()}
}))
function installPage(state,key){
  state.key=key
  clearTimeout(state.resize)
  clearTimeout(state.timer)
  state.port?.close()
  const {frame,emit}=state
  const readonly=key.startsWith('readonly')
  if(!(readonly||key.startsWith('form'))||key.length>500000){emit('failure');return}
  const value=key.slice(readonly?8:4)
  const parts=!value.startsWith('plain:')
  const payload=value.startsWith('parts:')||value.startsWith('plain:')?value.slice(6):value
  const split=payload.indexOf(':')
  if(split<1||split>60000){emit('failure');return}
  const css=payload.slice(split+1)
  const fragment=payload.slice(0,split)
  if(!css.includes('--')||!css.includes('button')){emit('failure');return}
  const {port1,port2}=new MessageChannel()
  state.port=port1
  state.timer=setTimeout(()=>emit('failure'),5000)
  port1.onmessage=({data})=>{
    if(state.port!==port1||typeof data!=='string')return
    if(/^height [1-9]\d{0,3}$/.test(data)&&Number(data.slice(7))<=4096){
      clearTimeout(state.timer)
      // Let the CSS transition settle before asking Swift to lay out the collection.
      clearTimeout(state.resize)
      state.resize=setTimeout(()=>{
        if(state.port!==port1)return
        frame.dataset.points=data.slice(7)
        frame.dataset.ready='true'
        emit(data)
      },100)
    }else if(data==='failure'){clearTimeout(state.timer);emit('failure')}
    else if(!readonly&&data==='form')emit(data)
    else if(!readonly&&(data==='clear'||/^review (Blue|Green)$/.test(data))){
      // A choice is a text edit. Route it through the same native delegate as typing.
      // No page script can select a target, read the draft or submit it.
      const fields=[...document.querySelectorAll('[data-dom-view]')].map(e=>e.shadowRoot?.querySelector('textarea'))
        .filter(e=>e&&e.getBoundingClientRect().width&&!e.disabled&&e.getRootNode().host.closest('[data-navigation-inactive=true],[inert]')===null)
      if(fields.length!==1||fields[0].composing){emit('no-editor');return}
      const field=fields[0]
      const previous=state.answer
      const value=field.value
      const answer=data==='clear'?'':'Lake color: '+data.slice(7)
      let prefix=value
      if(previous&&value===previous)prefix=''
      else if(previous&&value.endsWith('\n'+previous))prefix=value.slice(0,-previous.length-1)
      state.answer=answer
      field.value=prefix+(prefix&&answer?'\n':'')+answer
      field.dispatchEvent(new Event('input',{bubbles:true}))
    }
  }
  frame.onload=()=>{
    if(state.port!==port1)return
    frame.onload=null
    port1.postMessage({css,fragment,parts})
    frame.contentWindow.postMessage('connect','*',[port2])
  }
  frame.src='closed.html'+(readonly?'#readonly':'')
}

// Original 24-unit paths for symbol names absent from the bundled Lucide map.
const symbols={
 'arrow.left.arrow.right':'M21 7H3m6-5L3 7l6 5M3 17h18m-6-5 6 5-6 5',
 'arrow.triangle.branch':'M5 22V3m-4 5 4-5 4 5M5 17Q18 17 18 5m-4 4 4-5 4 5',
 'checkmark.shield':'M12 2 3 6v6q0 7 9 10 9-3 9-10V6zM7 12l4 4 6-8',
 'circle.lefthalf.filled':'M12 2a10 10 0 1 1 0 20a10 10 0 0 1 0-20 M12 2v20a10 10 0 0 1 0-20',
 'square.3.layers.3d':'M2 7l10-6 10 6-10 6zM6 10l-4 3 10 6 10-6-4-3M5 16l-3 2 10 5 10-5-3-2',
 questionmark:'M6 8a6 6 0 1 1 9 5.2Q12 15 12 17M12 21v.2',nosign:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M5 5l14 14',
 laptopcomputer:'M4 5h16v12H4zM1 19h22',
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
header.querySelector('button').onclick=()=>{
  const pop=document.querySelector('main.navigation-stack>.toolbar-item [data-testid=path-pop]')
  if(pop)pop.click()
  else history.back()
}
document.body.append(header)
// Apple HIG, standard Large. SwiftUIWeb flattens dynamic font styles
// to point sizes. Use the leading for each size. UITextView's natural
// line height is shorter. Its paragraph spacing goes between lines only.
const leading={11:13,12:16,13:18,15:20,16:21,17:22,20:25,22:28,28:34,34:41}
const natural={11:13,12:14,13:16,15:18,16:20,17:21,18:22,20:24,22:27,28:34,34:41}
function typography(nav){
 for(const el of nav.querySelectorAll('[data-layout-leaf=text]')){
   const size=parseFloat(el.style.fontSize)
   if(!size)continue
   const gap=Number(/\+ ([0-9.]+)px/.exec(el.style.lineHeight)?.[1]||0)
   const native=el.style.userSelect==='text'||!!el.closest('button,.icon-label')
   const line=(native?natural[size]:leading[size])||Math.ceil(size*1.2)
   const run=[size,gap,native].join('/')
   if(el.dataset.metrics===run&&el.style.getPropertyValue('--text-leading'))continue
   el.dataset.metrics=run
   el.style.setProperty('--text-leading',(line+gap)+'px')
   if(gap)el.style.setProperty('--text-trim',(-gap/2)+'px')
 }
}
// A Swift patch can replace the style attribute after the node mounted.
// Restore paint and corners from the current Swift data even on a paint-only
// update. Only write differences, so the observer settles after one pass.
function paintValue(el,name,value){
  if(el.style.getPropertyValue(name)!==value)el.style.setProperty(name,value)
}
function paintShape(item){
  const rounded=item.querySelector('[data-background-shape][data-shape-geometry=css-radius]')
  if(!rounded)return
  const corner=rounded.style.borderRadius
  if(corner)paintValue(item,'--rounded-corner',corner)
  const shadow=item.querySelector(':scope>.backdrop-layer>.shape-layer')
  if(shadow&&corner)paintValue(shadow,'border-radius',corner)
  for(const shape of item.querySelectorAll('[data-shape-paint]')){
    const value=shape.dataset.shapePaint
    if(CSS.supports('background',value))paintValue(shape,'--shape-ink',value)
    else shape.parentElement.dataset.paintWarning='⚠ Unsupported shape color'
  }
}
function paintSheet(panel){
  const fill=panel.querySelector('main')?.dataset.presentationBackground
  if(fill)paintValue(panel,'--sheet-fill',fill)
}
new MutationObserver(records=>{
  const items=new Set()
  for(const {target} of records){
    if(target.matches('.sheet-panel'))paintSheet(target)
    if(!target.matches('.shape-layer,.layout-item'))continue
    const item=target.closest('.layout-item')
    if(item)items.add(item)
  }
  for(const item of items)paintShape(item)
}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['style','data-shape-paint','data-shape-geometry']})
function refresh(){
  const nav=document.querySelector('#embedded-app-root>main')
  if(!nav)return
  typography(nav)
  sizeBodyText(nav)
  // Place warnings beside the actual row, link, or control.
  for(const node of nav.querySelectorAll('.section-row,a[href*="/files/page_"]')){
    let issue=''
    if(node.matches('a'))issue='⚠ Link only · No live page here'
    else if(!node.textContent.trim()&&!node.querySelector('input,textarea,button,svg,img,canvas,[data-dom-view],[role=progressbar]'))issue='⚠ Empty row · Check on iPhone'
    if(issue)node.dataset.missing=issue
    else delete node.dataset.missing
  }
  for(const el of nav.querySelectorAll('[data-a11y-hint^="Preview • "]'))el.title=el.dataset.a11yHint
  // Swift Charts uses a continuous domain for numeric x values. The
  // endpoints are the centers of the outer bars. Keep the Swift scale and
  // extend its plot from the leading label gutter to the trailing edge.
  for(const chart of nav.querySelectorAll('svg:has([data-chart-mark=bar])')){
    const grids=[...chart.querySelectorAll('line[data-chart-axis-grid=y]')]
    const labels=[...chart.querySelectorAll('text[data-chart-axis-label=y]')]
    const bars=[...chart.querySelectorAll('[data-chart-mark=bar] rect')]
    if(grids.length<2||!bars.length||!labels.length)continue
    const a=+grids[0].getAttribute('x1'),b=+grids[0].getAttribute('x2')
    const {width,height}=chart.viewBox.baseVal
    const bottom=+grids[0].getAttribute('y1'),top=+grids.at(-1).getAttribute('y1')
    if(b<=a||bottom<=top||!height)continue
    const gutter=a-1,span=width-gutter,step=Math.max(1,Math.ceil((labels.length-1)/3))
    const apply=(el,key,value)=>{if(el.style[key]!==value)el.style[key]=value}
    labels.forEach((t,i)=>{
      const value=Number(t.textContent.replaceAll(',',''))
      const label=Number.isFinite(value)?value.toLocaleString('en-US',{maximumFractionDigits:4}):t.textContent
      if(t.textContent!==label)t.textContent=label
      const y=height*(1-i/(labels.length-1))
      apply(t,'display',i%step&&i!==labels.length-1?'none':'')
      t.setAttribute('x',gutter-5)
      t.setAttribute('y',y+4)
      t.setAttribute('font-size','12')
      const line=grids[i]
      if(!line)return
      apply(line,'display',t.style.display)
      line.setAttribute('transform','translate(0 '+(y-line.getAttribute('y1'))+') scale('+(width/b)+' 1)')
    })
    for(const r of bars){
      const w=r.width.baseVal.value,center=+r.getAttribute('x')+w/2
      const x=gutter+span*(center-a)/(b-a)
      const sx=Math.min(8,span/bars.length*.72)/w,sy=height/(bottom-top)
      const move='translate('+(x-center*sx)+'px,'+(height-bottom*sy)+'px) scale('+sx+','+sy+')'
      if(r.dataset.position!==move||!r.style.transform){r.dataset.position=move;r.style.transform=move}
    }
  }
  // The Linux fallback uses equal-width figures even with pnum on.
  // Narrow 1 only in proportional numeric values, never in the chart scale.
  if(!CSS.supports('font','-apple-system-body'))for(const v of nav.querySelectorAll('.labeled-content>span:last-child>span')){
    const n=v.textContent
    if(/^[0-9.,]+[kMBT]?$/.test(n)){
      const tracking=-(n.match(/1/g)||[]).length*1.7/n.length+'px'
      if(v.style.getPropertyValue('--digit-tracking')!==tracking)v.style.setProperty('--digit-tracking',tracking)
    }
  }
  // Swift sizes the copy region to the longest painted line after wrapping.
  for(const node of nav.querySelectorAll('.section-row .vstack>.rich-text-run+span+span[data-text-fit]')){
    node.style.removeProperty('--line-w')
    const range=document.createRange()
    range.selectNodeContents(node)
    const widths=Array.from(range.getClientRects(),r=>r.width)
    if(widths.length>1)node.style.setProperty('--line-w',Math.ceil(Math.max(...widths))+'px')
  }
  for(const item of nav.querySelectorAll('.layout-item:has([data-clip-path])'))paintShape(item)
  const sheet=nav.querySelector('.sheet-panel main')
  const title=nav.dataset.navigationTitle||''
  const heading=header.querySelector('h1')
  const appearance=[...nav.querySelectorAll('[data-title-weight]')].find(el=>
    !el.closest('[inert],[data-navigation-inactive=true],.sheet-panel'))
  // Liberation Sans has no medium face. Keep the bold fallback for headings.
  const medium=CSS.supports('font','-apple-system-body')
  heading.style.fontWeight=appearance ? (medium ? appearance.dataset.titleWeight : '700') : ''
  heading.style.userSelect='text'
  if(heading.textContent!==title){
    heading.textContent=title
    // Fallback optical spacing for short and long multiword headlines.
    heading.dataset.spacing=!title.includes(' ')?'normal':title.length<10?'short':title.length>=18?'long':'normal'
  }
  header.querySelector('button').hidden=!(+nav.dataset.navigationDepth)
  header.classList.toggle('sheet-open',!!sheet)
  const panel=sheet?.closest('.sheet-panel')
  if(panel?.dataset.presentationDetentSelection?.startsWith('height(')){
    paintSheet(panel)
    header.style.setProperty('--sheet-title-y',Math.max(63,innerHeight-panel.offsetHeight-8)+26+'px')
  }else header.style.removeProperty('--sheet-title-y')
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
new MutationObserver(refresh).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-navigation-title','data-dynamic-type-size','data-presentation-detent-selection','data-navigation-depth','data-lucide-fallback']})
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
    input.addEventListener("keydown",event=>event.stopPropagation())
    input.style.cssText='font:15px/20px var(--phone-font);resize:none;outline:none;border:0;background:transparent;color:#302c24;display:block;padding:0;width:100%;height:20px'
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
// Named revisions are immutable. They are published only after the Swift check.
if(!document.querySelector('meta[name=route]')){
syncBuild()
setInterval(syncBuild,300)
}
document.addEventListener('click',event=>{
  if(event.target.closest('[aria-label="Open iOS Settings"]')){
    event.preventDefault()
    event.stopImmediatePropagation()
    notice('⚠ iOS Settings needs an iPhone. No permission changed.')
  }
},true)

// Let a native textarea own selection, focus, IME and the caret. Paint the
// attributed runs behind it from the Swift editor's UTF-16 ranges.
// An update can replace the web mount. Keep the active UTF-16 selection
// through the replacement, but never move focus to a different page.
let activeField
components.define('styled-editor',()=>({
  mount(host,root,emit,state){
    host.style.cssText='display:block;width:100%;min-height:48px;position:relative'
    const style=document.createElement('style')
    style.textContent=`
     section{position:relative;min-height:48px}
     textarea,pre{font:16px/20px var(--phone-font);box-sizing:border-box;width:100%;padding:14px 16px;margin:0;white-space:pre-wrap;overflow-wrap:anywhere;border:none;outline:none}
     pre{color:#5f594d;pointer-events:none;position:absolute;inset:0}
     textarea{background:none;color:transparent;caret-color:#4761a0;resize:none;display:block;position:relative}
     textarea::placeholder{color:#70685d}
     textarea::selection{background:#618dfe50}
     nav{display:none;align-items:center;padding:2px 8px;border-top:1px solid #e6e5e3;gap:4px}
     :host(:focus-within) nav{display:flex}
     button{font:15px var(--phone-font);border:none;background:none;border-radius:12px;padding:10px 8px;color:#302c24}
     button[aria-pressed=true]{background:#e5eafd}
     button:disabled{opacity:.42}
     button:last-child{margin-left:auto;font-weight:600}
     i{display:inline-block;width:18px;text-align:left;font-style:normal}`
    const panel=document.createElement('section'),paint=document.createElement('pre'),input=document.createElement('textarea'),bar=document.createElement('nav')
    paint.setAttribute('aria-hidden','true')
    input.spellcheck=false
    panel.append(paint,input)
    root.append(style,panel,bar)
    const remember=()=>{
      activeField={label:input.getAttribute('aria-label'),start:input.selectionStart,end:input.selectionEnd,time:performance.now(),input}
    }
    const send=(kind)=>{if(model.pending)model.flush();remember();emit([kind,input.selectionStart,input.selectionEnd-input.selectionStart].join('\n'))}
    for(const label of ['Bold','List','Undo','Redo','Done']){
      const button=document.createElement('button')
      button.textContent=label
      button.onmousedown=e=>e.preventDefault()
      button.onclick=()=>label==='Done'?input.blur():send(label.toLowerCase())
      bar.append(button)
    }
    const model={paint,input,bar,value:'',composing:false}
    input.onfocus=()=>{remember();if(!model.restoring)emit('focus')}
    input.onblur=()=>{
      if(model.pending)model.flush()
      const was=activeField
      queueMicrotask(()=>{
        if(!input.isConnected&&activeField===was&&was?.input===input&&!document.querySelector('[data-dom-view]'))emit('blur')
        if(input.isConnected&&was?.input===input&&activeField===was&&root.activeElement!==input){
          activeField=null;emit('blur')
        }
      })
    }
    input.onselect=()=>{if(!model.restoring&&root.activeElement===input)send('select')}
    input.onkeydown=e=>{
      e.stopPropagation()
      if(!e.ctrlKey&&!e.metaKey)return
      const k=e.key.toLowerCase()
      if(k==='b'||k==='z'){e.preventDefault();send(k==='b'?'bold':e.shiftKey?'redo':'undo')}
    }
    input.oncompositionstart=()=>{model.composing=true;paint.hidden=true;input.style.color='#302c24'}
    input.oncompositionend=()=>{model.composing=false;paint.hidden=false;input.style.color='';input.oninput()}
    input.oninput=()=>{
      if(model.composing)return
      clearTimeout(model.timer)
      model.pending=true
      paint.hidden=true
      input.style.color='#302c24'
      input.style.height='0px'
      input.style.height=Math.max(input.scrollHeight,48)+'px'
      model.timer=setTimeout(model.flush,180)
    }
    model.flush=()=>{
      clearTimeout(model.timer)
      model.pending=false
      paint.hidden=false
      input.style.color=''
      const old=model.value,value=input.value
      if(old===value)return
      let start=0,tail=0
      while(start<Math.min(old.length,value.length,input.selectionStart)&&old[start]===value[start])start++
      while(tail<Math.min(old.length-start,value.length-start)&&old[old.length-tail-1]===value[value.length-tail-1])tail++
      model.value=value
      paint.textContent=value
      remember()
      emit(['replace',start,old.length-start-tail,value.slice(start,value.length-tail)].join('\n'))
    }
    renderText(model,state)
    const previous=activeField
    if(previous&&previous.label===input.getAttribute('aria-label')&&performance.now()-previous.time<600){
      queueMicrotask(()=>{
        if(!input.isConnected||previous.input.isConnected)return
        model.restoring=true
        input.focus({preventScroll:true})
        input.setSelectionRange(previous.start,previous.end)
        remember()
        requestAnimationFrame(()=>model.restoring=false)
      })
    }
    return model
  },
  update:renderText,dispose({input,timer}){clearTimeout(timer);input.closest('section')?.remove()}
}))
function renderText(model,state){
  const {input,paint,bar}=model
  if(!state||model.composing||model.pending)return
  const [label,placeholder,flags,runs,markers,...lines]=state.split('\n')
  const value=lines.join('\n')
  input.setAttribute('aria-label',label)
  input.placeholder=placeholder
  model.value=value
  if(input.value!==value)input.value=value
  input.style.height='0px'
  input.style.height=Math.max(input.scrollHeight,48)+'px'
  paint.replaceChildren()
  // Keep markers inside the editor inset. Reserve the same first-line
  // advance for the native selection and the painted text.
  input.style.textIndent=markers.startsWith('0,')?'18px':'0'
  const signs=new Map(markers.split(';').filter(Boolean).map(s=>s.split(',')))
  for(const run of runs.split(';').filter(Boolean)){
    const [start,n,style]=run.split(',').map(Number)
    const span=document.createElement('span')
    if(style&1)span.style.webkitTextStroke='.65px currentColor'
    if(style&2)span.style.fontStyle='italic'
    if(style&4)span.style.textDecoration='line-through'
    if(style&8)span.style.textDecoration='underline'
    if(style&16)span.style.background='#f0ece4'
    for(let i=start;i<start+n;){
      const sign=signs.get(String(i))
      if(sign){const marker=document.createElement('i');marker.textContent=sign;span.append(marker)}
      const br=value.indexOf('\n',i),next=br<0?start+n:Math.min(start+n,br+1)
      span.append(document.createTextNode(value.slice(i,next)))
      i=next
    }
    paint.append(span)
  }
  for(const [i,b] of [...bar.children].entries()){
    if(i<2)b.setAttribute('aria-pressed',String(flags[i]==='1'))
    else if(i<4)b.disabled=flags[i]!=='1'
  }
}
new MutationObserver(records=>{
  if(records.some(({target})=>target.matches('[data-chart-mark=bar] rect')))refresh()
}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['x','width','style']})

// Let the browser scroll. Pass coordinates and measured hosted-cell heights
// back to the Swift delegate and custom collection layout.
components.define('ui-collection',()=>({
  mount(host,root,emit,state){
    const instance={state,live:true}
    requestAnimationFrame(()=>{
      if(!instance.live)return
      const content=host.closest('.backdrop-layer')?.querySelector('[data-testid=collection-content]')
      const list=content?.closest('.scroll-view')
      if(!list){notice('⚠ Collection surface unavailable');return}
      let dragging=false,stop,raf,last='',intentUntil=0
      // Browser layout can clamp scrollTop while a cell is being measured.
      // Only a gesture or keyboard command can start a drag in Swift.
      const intend=()=>{intentUntil=performance.now()+400}
      const gestures=['wheel','touchmove','pointerdown','keydown']
      for(const type of gestures)list.addEventListener(type,intend,{passive:true})
      const sync=()=>{
        if(!instance.live||!list.clientHeight)return
        const sizes=[list.clientWidth,list.clientHeight-parseFloat(getComputedStyle(list).paddingTop)]
        for(const row of content.querySelectorAll('[data-testid^="collection-item-"]')){
          sizes.push(+row.dataset.testid.slice(16),Math.ceil(row.getBoundingClientRect().height))
        }
        const msg='size,'+sizes.join(',')
        if(last!==msg){last=msg;emit(msg)}
      }
      const resize=new ResizeObserver(()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(sync)})
      const watch=()=>{
        resize.observe(list)
        for(const row of content.querySelectorAll('[data-testid^="collection-item-"]'))resize.observe(row)
        cancelAnimationFrame(raf);raf=requestAnimationFrame(sync)
      }
      const observer=new MutationObserver(watch)
      observer.observe(content,{childList:true,subtree:true})
      watch()
      const scroll=()=>{
        if(!dragging&&(performance.now()>intentUntil||Math.abs(list.scrollTop-Number(instance.state.split('|')[1]))<1))return
        if(!dragging){dragging=true;emit('drag')}
        emit('y,'+list.scrollTop)
        clearTimeout(stop)
        stop=setTimeout(()=>{dragging=false;intentUntil=0;emit('end')},125)
      }
      const click=e=>{
        if(e.target.closest('input,textarea,button,iframe,a'))return
        const box=list.getBoundingClientRect()
        emit('tap,'+(e.clientX-box.x)+','+(e.clientY-box.y-parseFloat(getComputedStyle(list).paddingTop)))
      }
      list.addEventListener('scroll',scroll,{passive:true})
      list.addEventListener('click',click)
      const jump=()=>emit("top")
      header.querySelector(".status").addEventListener("click",jump)
      instance.sync=()=>requestAnimationFrame(()=>{if(instance.live&&!dragging)list.scrollTop=Number(instance.state.split('|')[1])})
      instance.sync()
      instance.close=()=>{
        clearTimeout(stop);cancelAnimationFrame(raf);resize.disconnect();observer.disconnect()
        for(const type of gestures)list.removeEventListener(type,intend)
        list.removeEventListener('scroll',scroll);list.removeEventListener('click',click)
        header.querySelector(".status").removeEventListener("click",jump)
      }
    })
    return instance
  },
  update(instance,state){if(instance.state!==state){instance.state=state;instance.sync?.()}},
  dispose(instance){instance.live=false;instance.close?.()}
}))
document.addEventListener('click',event=>{
  const option=event.target.closest('.segment-item')
  if(option?.textContent.trim()==='Dark')notice('Dark selected. The preview only draws the light theme.')
})

// DOMView modifiers share the content's rectangle, even for nested backgrounds.
function actionTarget(host) {
  return host.closest('.backdrop-layer') || host.parentElement
}
components.define('local-pan',()=>({
  mount(host,root,emit){
    const c=new AbortController(),opt={signal:c.signal}
    requestAnimationFrame(()=>{
      if(c.signal.aborted)return
      const area=actionTarget(host)
      area.dataset.localPan='true'
      area.style.touchAction='pan-y'
      let gesture=null
      function deliver(kind,event){
        const r=area.getBoundingClientRect()
        const x=event.clientX-r.left,y=event.clientY-r.top
        const elapsed=Math.max(1,event.timeStamp-gesture.time)/1000
        emit([kind,x,y,(event.clientX-gesture.x)/elapsed,(event.clientY-gesture.y)/elapsed].join(' '))
        Object.assign(gesture,{x:event.clientX,y:event.clientY,time:event.timeStamp})
      }
      area.addEventListener('pointerdown',e=>{
        if(!e.isPrimary||e.button!==0)return
        gesture={id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp,started:false}
        area.setPointerCapture(e.pointerId)
      },opt)
      area.addEventListener('dragstart',e=>e.preventDefault(),opt)
      area.addEventListener('pointermove',e=>{
        if(e.pointerId!==gesture?.id)return
        if(!gesture.started&&Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)<4)return
        deliver(gesture.started?'change':'begin',e)
        gesture.started=true
      },opt)
      for(const type of ['pointerup','pointercancel'])area.addEventListener(type,e=>{
        if(e.pointerId!==gesture?.id)return
        if(gesture.started){
          deliver(type==='pointerup'?'end':'cancel',e)
          area.dataset.panEnded=String(performance.now())
        }
        gesture=null
      },opt)
    })
    return c
  },
  update(){},dispose(c){c.abort()}
}))
function updateLocalClip(v){
  if(!v.area||!v.state.startsWith('clip '))return
  const [,edge,width]=v.state.split(' ')
  const cut='max(0px, calc(100% - '+Number(width)+'px))'
  v.area.style.clipPath=edge==='leading'?'inset(0 '+cut+' 0 0)':'inset(0 0 0 '+cut+')'
}
components.define('local-action',()=>({
  mount(host,root,emit,state){
    const ctrl=new AbortController(),v={state,ctrl},opt={signal:ctrl.signal}
    requestAnimationFrame(()=>{
      if(ctrl.signal.aborted)return
      const area=v.area=actionTarget(host)
      if(state.startsWith('clip ')){updateLocalClip(v);return}
      if(state==='tap')area.addEventListener('click',e=>{
        if(performance.now()-Number(area.querySelector('[data-pan-ended]')?.dataset.panEnded)<200)return
        const r=area.getBoundingClientRect()
        emit((e.clientX-r.left)+' '+(e.clientY-r.top))
      },opt)
      if(state==='adjust'){
        area.tabIndex=0
        area.setAttribute('role','spinbutton')
        area.addEventListener('keydown',e=>{
          if(['ArrowUp','ArrowDown','ArrowRight','ArrowLeft'].includes(e.key)){
            e.preventDefault()
            emit(['ArrowUp','ArrowRight'].includes(e.key)?'up':'down')
          }
        },opt)
      }
      if(state.startsWith('action ')){
        const button=document.createElement('button')
        button.innerText=state.slice(7)
        button.style.cssText='position:absolute;inset:0 auto auto 0;clip-path:inset(50%);width:1px;height:1px'
        button.addEventListener('focus',()=>button.style.cssText='position:absolute;left:8px;top:8px;z-index:10')
        button.addEventListener('blur',()=>button.style.clipPath='inset(50%)')
        button.onclick=()=>emit('invoke')
        root.append(button)
      }
    })
    return v
  },
  update(v,state){v.state=state;updateLocalClip(v)},dispose(v){v.ctrl.abort()}
}))

// A small Core Graphics bitmap context. SwiftUIWeb still lays out the Image.
// The canvas only rasterizes its pixels. The command set never executes script.
components.define('core-bitmap',()=>{
  function paint(host,state) {
    if(host.rendered===state)return
    host.rendered=state
    try {
      const lines=state.split('\n')
      const [width,height]=lines.shift().split(' ').map(Number)
      let index=0
      function draw(w,h,initial=null) {
        if(!(w>0 && h>0 && w<=4096 && h<=4096))throw Error('Bitmap size')
        const bitmap=document.createElement('canvas')
        bitmap.width=w
        bitmap.height=h
        const c=bitmap.getContext('2d')
        c.imageSmoothingQuality='high'
        if(initial)c.setTransform(initial)
        else c.setTransform(1,0,0,-1,0,h)
        for(;index<lines.length;) {
          const line=lines[index++],split=line.indexOf(' ')
          const op=split<0?line:line.slice(0,split),arg=line.slice(split+1)
          if(op==='end'||op==='endLayer')break
          if(op==='rgba'){
            const data=atob(arg)
            if(data.length!==4*w*h)throw Error('Bitmap length')
            const pixels=c.createImageData(w,h)
            for(let i=0;i<data.length;i+=4){
              const a=data.charCodeAt(i+3)
              pixels.data[i+3]=a
              if(a)for(let j=i;j<i+3;j++)pixels.data[j]=data.charCodeAt(j)*255/a
            }
            c.putImageData(pixels,0,0)
            continue
          }
          if(['clip','stroke','fill'].includes(op)){c[op](new Path2D(arg));continue}
          const values=arg.split(' '),n=values.map(Number)
          switch(op) {
            case 'save':c.save();break
            case 'restore':c.restore();break
            case 'translate':c.translate(...n);break
            case 'scale':c.scale(...n);break
            case 'rotate':c.rotate(n[0]);break
            case 'alpha':c.globalAlpha=n[0];break
            case 'join':c.lineJoin=arg;break
            case 'cap':c.lineCap=arg;break
            case 'width':c.lineWidth=n[0];break
            case 'fillColor':c.fillStyle=arg;break
            case 'strokeColor':c.strokeStyle=arg;break
            case 'shadow':
              c.shadowOffsetX=n[0];c.shadowOffsetY=n[1];c.shadowBlur=n[2];c.shadowColor=values[3]
              break
            case 'image':{
              const [iw,ih,x,y,bw,bh]=n,child=draw(iw,ih)
              c.save();c.translate(x,y+bh);c.scale(1,-1)
              c.drawImage(child,0,0,bw,bh);c.restore()
              break
            }
            case 'layer':{
              const layer=draw(w,h,c.getTransform())
              c.save();c.resetTransform();c.drawImage(layer,0,0);c.restore()
              break
            }
            case 'linear':
            case 'radial':{
              const stops=op==='linear'?4:6
              const g=stops===4?c.createLinearGradient(...n.slice(0,4)):c.createRadialGradient(...n.slice(0,6))
              for(let i=stops;i<values.length;i+=2)g.addColorStop(n[i],values[i+1])
              c.save();c.fillStyle=g;c.fillRect(-16384,-16384,32768,32768);c.restore()
              break
            }
            default:throw Error('Unsupported drawing command')
          }
        }
        return bitmap
      }
      const bitmap=draw(width,height)
      bitmap.dataset.bitmap='swift'
      bitmap.style.cssText='display:block;width:100%;height:100%'
      host.replaceChildren(bitmap)
    } catch(error) {
      host.textContent='⚠ Bitmap unavailable'
      console.warn('Bitmap unavailable',error.message)
    }
  }
  return {
    mount(host,root,emit,state){paint(root,state);return root},
    update(root,state){paint(root,state)},
    dispose(root){root.replaceChildren();delete root.rendered}
  }
})

components.define('navigation-font',()=>({
  mount(host,root,emit,state){host.dataset.titleWeight=state;queueMicrotask(refresh);return host},
  update(host,state){if(host.dataset.titleWeight!==state){host.dataset.titleWeight=state;queueMicrotask(refresh)}},
  dispose(host){delete host.dataset.titleWeight;queueMicrotask(refresh)}
}))

// The app supplies a copy value through UIPasteboard. A second explicit tap
// gives browsers that require a user activation a chance to write it.
components.define('copy-request',()=>({
  mount(host,root,emit,state){
    const instance={state}
    if(state)offerCopy(instance,state)
    return instance
  },
  update:offerCopy,
  dispose(instance){instance.button?.remove()}
}))
let lastCopyRequest=""
function offerCopy(instance,state){
    if(state && lastCopyRequest===state)return
    if(state)lastCopyRequest=state
    if(instance.last===state)return
    instance.last=state
    instance.button?.remove()
    if(!state)return
    const button=document.createElement('button')
    button.className='copy-offer'
    button.textContent='Copy'
    button.addEventListener('click',async()=>{
      try{await navigator.clipboard.writeText(state.slice(state.indexOf('|')+1));notice('Copied')}
      catch{notice('Copy unavailable. Select the text in the browser.')}
      button.remove()
    })
    document.body.append(button)
    instance.button=button
    setTimeout(()=>button.remove(),4500)
}
// UIKit measures in local points and cancels holds that turn into drags.
components.define('ui-press',()=>({
  mount(host,root,emit,state){
    const controller=new AbortController(),opt={signal:controller.signal,passive:true}
    const area=host.closest('.overlay-layer,.backdrop-layer')||host.parentElement
    let current
    const instance={controller,state,close:()=>finish('cancel')}
    function send(p,kind,e){
      const b=area.getBoundingClientRect()
      emit([kind,p.index,e.clientX-b.x,e.clientY-b.y,b.width,b.height].join(','))
    }
    function finish(kind,e){
      if(!current||e&&e.pointerId!==current.id)return
      for(const p of current.positions){
        clearTimeout(p.timer)
        if(p.began)send(p,kind,e||current.start)
      }
      current=null
    }
    area.addEventListener('pointerdown',e=>{
      if(!e.isPrimary||e.button!==0||e.target.closest('iframe,textarea,input'))return
      finish('cancel')
      const positions=instance.state.split('|').filter(Boolean).map((s,index)=>{
        const [seconds,limit]=s.split(',').map(Number)
        const p={index,limit,began:false}
        const begin=()=>{p.began=true;send(p,'begin',e)}
        if(seconds>0)p.timer=setTimeout(begin,seconds*1000)
        else begin()
        return p
      })
      current={id:e.pointerId,start:e,positions}
    },opt)
    window.addEventListener('pointermove',e=>{
      if(!current||current.id!==e.pointerId)return
      for(const p of current.positions){
        if(p.began)send(p,'move',e)
        else if(Math.hypot(e.clientX-current.start.clientX,e.clientY-current.start.clientY)>p.limit)clearTimeout(p.timer)
      }
    },opt)
    window.addEventListener('pointerup',e=>finish('end',e),opt)
    window.addEventListener('pointercancel',e=>finish('cancel',e),opt)
    return instance
  },
  update(instance,state){instance.state=state},
  dispose(instance){instance.close();instance.controller.abort()}
}))
components.define('outside-tap',()=>({
  mount(host,root,emit){
    const outside=e=>{
      const area=host.closest('.overlay-layer,.backdrop-layer')||host.parentElement
      if(area&&!area.contains(e.target))emit('outside')
    }
    document.addEventListener('click',outside,true)
    return outside
  },
  dispose(fn){document.removeEventListener('click',fn,true)}
}))

// Deliver size changes as an environment update, even on an open page.
let requestedType='large'
const typeClients=new Set()
function typeNotice(){
  const current=document.querySelector('[data-dynamic-type-size]:not([data-navigation-inactive=true] *)')?.dataset.dynamicTypeSize
  const size=current||'large'
  let warning=''
  if(requestedType!=='large'&&requestedType!==current)warning='⚠ Text size did not reach this page'
  else if(size!=='large')warning='⚠ Approximate body sizes · Check wrapping on iPhone'
  let output=document.getElementById('type-warning')
  if(!warning){output?.remove();return}
  if(!output){
    output=document.createElement('output')
    output.id='type-warning'
    output.className='preview-gap'
    document.body.append(output)
  }
  if(output.textContent!==warning)output.textContent=warning
}
components.define('type-control',()=>({
  mount(host,root,emit){
    typeClients.add(emit)
    if(requestedType!=='large')requestAnimationFrame(()=>{if(typeClients.has(emit))emit(requestedType)})
    return emit
  },
  update(){},dispose(emit){typeClients.delete(emit)}
}))
window.addEventListener('message',e=>{
  if(e.origin!==location.origin||e.source!==parent)return
  const size=e.data?.previewTextSize
  if(!['small','large','xLarge','xxLarge','xxxLarge'].includes(size))return
  requestedType=size
  for(const send of typeClients)send(size)
  setTimeout(typeNotice,350)
})
new MutationObserver(typeNotice).observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-dynamic-type-size','data-navigation-depth']})

// Keep an unsupported part visible in captures. Avoid changing the size
// Swift measures. A scrollable list can deliberately hide lower rows.
function checkPresentation(){
  for(const panel of document.querySelectorAll('.sheet-panel')){
    const value=panel.dataset.presentationDetentSelection
    const box=panel.getBoundingClientRect()
    // A sliding presentation crosses the viewport edge. Recheck the
    // final position even when the animation ends without another patch.
    const moving=[]
    for(let node=panel;node;node=node.parentElement){
      for(const effect of node.getAnimations()){
        if(effect.playState==='running'&&Number.isFinite(effect.effect?.getComputedTiming().endTime))moving.push(effect.finished)
      }
    }
    if(moving.length)Promise.allSettled(moving).then(checkAfterLayout)
    const issue=value&&!/^(large|medium|height\(\d+(?:\.\d+)?\))$/.test(value)
        ?'⚠ Sheet size unavailable'
        :!moving.length&&box.height>0&&(box.y<0||box.bottom>innerHeight+1||box.bottom<innerHeight-12)
         ?'⚠ Sheet bounds · Check on iPhone':''
    if(issue)panel.dataset.sheetWarning=issue
    else delete panel.dataset.sheetWarning
  }
  for(const list of document.querySelectorAll('.scroll-view:has(>[data-testid=collection-content])')){
    if(list.scrollTop>1)continue
    const row=list.querySelector('[data-testid="collection-item-0"]')
    if(!row||!row.getBoundingClientRect().width)continue
    const start=list.getBoundingClientRect().top+parseFloat(getComputedStyle(list).paddingTop)
    row.toggleAttribute('data-inset-error',row.getBoundingClientRect().top<start-1)
  }
}
let inspectTimer
function checkAfterLayout(){
  clearTimeout(inspectTimer)
  inspectTimer=setTimeout(checkPresentation,180)
}
new MutationObserver(checkAfterLayout).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-presentation-detent-selection','data-navigation-depth']})
addEventListener('resize',checkAfterLayout)
document.addEventListener('scroll',checkAfterLayout,true)

// SwiftUIWeb exports some semantic text styles as fixed pixel sizes. In the
// body range these are indistinguishable from fixed system fonts. Mark the
// approximation in the picture. Keep trait-scaled titles at the Swift size.
function sizeBodyText(nav){
 const steps={small:-2,xLarge:2,xxLarge:4,xxxLarge:6}
 for(const el of nav.querySelectorAll('[data-dynamic-type-size] [data-layout-leaf=text]')){
   const delta=steps[el.closest('[data-dynamic-type-size]').dataset.dynamicTypeSize]
   const nominal=parseFloat(el.style.fontSize||el.parentElement.style.fontSize)
   if(!delta||![11,12,13,15,16,17].includes(nominal)){
     el.removeAttribute('data-adapt-text')
     continue
   }
   const size=Math.max(11,nominal+delta)
   const gap=Number(/\+ ([0-9.]+)px/.exec(el.style.lineHeight)?.[1]||0)
   el.dataset.adaptText=String(size)
   el.style.setProperty('--adapt-size',size+'px')
   el.style.setProperty('--adapt-line',((leading[size]||Math.round(1.22*size))+gap)+'px')
 }
}
