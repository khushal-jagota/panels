// Named pages replay the same visible controls a reviewer can use.
;(async()=>{
 const plan=JSON.parse(document.querySelector('meta[name=route]').content)
 const status=await fetch('status.json',{cache:'no-store'}).then(r=>r.json()).catch(()=>({omitted:['Build status unavailable']}))
 if(status.omitted?.length){
   const el=document.createElement('output')
   el.id='preview-excluded'
   el.className='preview-gap'
   el.title=status.omitted.join(' · ')
   el.textContent='⚠ Outside this build · '+status.omitted.slice(0,2).join(' · ')+(status.omitted.length>2?' +'+(status.omitted.length-2):'')
   document.body.append(el)
 }
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
 const visible=el=>el?.getBoundingClientRect().width>0&&!el.closest('[inert],[data-transition-leaving],[data-navigation-inactive=true]')
 function find(step){
   if(step.startsWith('@')){
     const node=document.querySelector('[data-testid="'+CSS.escape(step.slice(1))+'"]')
     return node?.querySelector('summary')||node
   }
   if(step.startsWith('!')){
     const roots=[document,...Array.from(document.querySelectorAll('[data-dom-view]'),host=>host.shadowRoot).filter(Boolean)]
     return roots.flatMap(root=>Array.from(root.querySelectorAll('textarea'))).filter(visible).at(-1)
   }
   return [...document.querySelectorAll('span,button,a,summary,[role=menuitem]')].find(el=>visible(el)&&el.textContent.trim()===step)
 }
 for(const step of plan){
   let el
   for(let i=0;i<100;i++){
     el=find(step)
     if(visible(el))break
     await sleep(80)
   }
   if(!visible(el)){
     document.body.dataset.route='failed'
     const warning=document.createElement('output')
     warning.id='feedback'
     warning.textContent='⚠ Page did not open. Missing control • '+step
     document.body.append(warning)
     return
   }
   if(step.startsWith('!')){
     el.focus()
     await sleep(100)
     el=find(step)
     if(!el){document.body.dataset.route='failed';return}
     el.value=step.slice(1)
     el.dispatchEvent(new Event('input',{bubbles:true}))
   }else{
     el.scrollIntoView({block:'nearest'})
     el.click()
   }
   await sleep(600)
 }
 if(status.expectLive){
   const ready=()=>[...document.querySelectorAll('[data-dom-view]')].some(node=>
     node.shadowRoot?.querySelector('iframe[data-ready=true]')&&visible(node))
   const failed=()=>[...document.querySelectorAll('[data-testid="preview-missing"]')].some(node=>
     visible(node)&&node.textContent.includes('Page did not load'))
   for(let i=0;i<80&&!ready()&&!failed();i++)await sleep(100)
   if(failed()){document.body.dataset.route='failed';return}
   if(!ready()){
     const warning=document.createElement('span')
     warning.className='preview-gap'
     warning.textContent='⚠ Unsupported in preview • The live page did not open'
     const link=document.querySelector('[data-testid=chat-page],a[href*="/files/page_"]')
     if(link)link.after(warning)
     else {warning.id='feedback';document.body.append(warning)}
     document.body.dataset.route='failed'
     return
   }
 }
 document.body.dataset.route='ready'
})()
