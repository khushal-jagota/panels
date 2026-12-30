const fs=require('node:fs')
module.exports=async function(p,screen) {
 if(!['settings','types','design','server','independent'].includes(screen))return
 const file=screen==='independent'?'settings-edited':screen==='design'?'design-native':screen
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
   return elements.map(({label,x,y,width,height})=>{
     const node=lookup[label]||rows.find(row=>row.textContent.includes(label.split(' • ')[0]))
     const expected=[x,y,width,height]
     if(!node||!node.getClientRects().length)return {label,expected,missing:true}
     const box=node.getBoundingClientRect()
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
