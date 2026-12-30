const fs=require('node:fs')
module.exports=async function(p,screen) {
 if(!['settings','types','design','server','independent','review'].includes(screen))return
 const file=screen==='independent'?'settings-edited':['review','design'].includes(screen)?screen+'-native':screen
 const path='../artifacts/apple/'+file+'.json'
 const apple=JSON.parse(fs.readFileSync(path))
 const boxes=await p.evaluate(({screen,elements})=>{
   const nav=document.querySelector('#embedded-app-root>main')
   const sheet=nav.querySelector('.sheet-panel')
   const root=sheet||nav.lastElementChild
   const rows=[...root.querySelectorAll('.section-row')]
   const lookup={
     Back:document.querySelector('#phone-header button'),
     Server:document.querySelector('#phone-header h2'),
     Cancel:root.querySelector('[data-toolbar-placement=cancellation-action] button'),
     Save:root.querySelector('[data-toolbar-placement=confirmation-action] button'),
     'HTTPS Address':root.querySelector('.section-heading'),
     'HTTPS address':rows[0],
     'https://demo.example.org':root.querySelector('input'),
     'Find a task type or model':root.querySelector('input.search-input')
   }
   const title=document.querySelector('#phone-header h1')
   lookup[title.textContent]=title
   if(screen==='review'){
     const by=id=>[...root.querySelectorAll('[data-testid="'+id+'"]')].find(e=>e.getClientRects().length)
     const card=by('review-content'),field=by('conversation-input-box'),msg=by('review.message.1')
     Object.assign(lookup,{
       'Open conversation':by('review.openConversation'),Skip:by('review.skip'),More:by('review.actions')?.querySelector('summary'),
       Attachments:field?.querySelector('summary'), 'Lake poster':card?.querySelector('.padding>.vstack>.frame-box>span'),
       'The lake poster is ready. Does the sky need more color?':msg?.querySelector('span[data-layout-leaf=text]'),
       'Picture strip':msg?.querySelector('.backdrop-layer:has([data-testid=picture])'),'Lake picture':by('picture'),
       'Reply…':field?.querySelector('textarea')||by('conversation-input')||Array.from(field?.querySelectorAll('[data-dom-view]')||[],e=>e.shadowRoot?.querySelector('textarea')).find(Boolean),'Composer border':field,'Mark read':by('review.markRead'),
       'Message card':msg?.closest('.backdrop-layer')
     })
   }
   return elements.map(({label,x,y,width,height})=>{
     const node=lookup[label]||rows.find(row=>row.textContent.includes(label.split(' • ')[0]))
     const expected=[x,y,width,height]
     if(!node||!node.getClientRects().length)return {label,expected,missing:true}
     let box=node.getBoundingClientRect()
     if(screen==='review'&&node.matches('span')){const range=document.createRange();range.selectNodeContents(node);box={x:box.x,y:box.y,width:Math.max(...Array.from(range.getClientRects(),r=>r.width)),height:box.height}}
     const actual=[box.x,box.y,box.width,box.height]
     const delta=actual.map((n,i)=>n-expected[i])
     const lines=[]
     const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
     while(walker.nextNode()){
       const text=walker.currentNode
       if(!text.textContent.trim())continue
       const r=document.createRange()
       r.selectNodeContents(text)
       lines.push([text.nodeValue,r.getClientRects().length])
     }
     return {label,expected,actual,delta,max:Math.max(...delta.map(Math.abs)),lines}
   })
 },{screen,elements:apple.elements})
 fs.writeFileSync('../build-cache/'+screen+'.json',JSON.stringify(boxes,null,2))
}
