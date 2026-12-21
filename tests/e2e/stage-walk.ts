import { api, decide, bindConversation, expect, openPage, test } from './support/fixtures.ts';
import { post } from './support/conversation.ts';
import { launchDesktopApp, waitForScreens } from './support/desktop.ts';
import { writeFileSync } from 'node:fs';
for (const mode of ['web','desktop']) test(mode, async ({signalServer: server,newContext})=>{
 const out=process.env.PANELS_UI_PROOF_DIR+'/'+mode;
 const project=await api.post(server,'/api/projects',{name:'Private proof'});
 const item=await api.post(server,'/api/managers',{title:'Field notes',project_id:project.id});
 const ids:string[]=[];
 for(let i=0;i<15;i++){
  const t=await api.post(server,'/api/tickets',{title:i===0?'Compare field notes':i===1?'Collect observations':'Field report '+i,worker_type:'coding',brief:'Check the notes.',manager:{kind:'manager',id:item.id}});
  await decide(server,String(t.id),'approve-'+i,{decision:'approve',field:'brief',next_ceiling:'needs_what_changes',next_holder:{kind:'owner',id:'owner'}});
  ids.push(String(t.id));
  if(i<2){
   await post(server,'/api/test/signals/notebook'+i+'/start');
   if(i===1)await post(server,'/api/test/signals/notebook1/finish');
   await bindConversation(server,'ticket',String(t.id),'notebook'+i);
  }
 }
 const desktop=mode==='desktop'?await launchDesktopApp({localServerAddress:server.base}):null;
 const route='#/workspace/item/'+item.id;
 const page=desktop?.window??await openPage(await newContext(),server,route,'section[data-screen="workspace"]');
 try{
 if(desktop){
  await page.getByRole('radio',{name:'On this Mac'}).click();
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await page.getByRole('radio',{name:'Yes, connect to it'}).click();
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await page.fill('#address',server.base);
  await page.click('#connect');
  await waitForScreens(page,'section[data-screen="workspace"]');
  await page.evaluate(r=>location.hash=r,route);
 }
 await page.setViewportSize({width:1440,height:1200});
 const rail=page.locator('.board-workspace-left a[data-ticket-id]');
 await expect(rail).toHaveCount(15,{timeout:15000});
 await page.mouse.move(900,40);
 await page.evaluate(()=>{
  const state=(window as any).proof={crossed:[] as string[],records:[] as string[],models:[] as any[]};
  document.addEventListener('pointerover',e=>{
   const id=(e.target as Element).closest('a[data-ticket-id]')?.getAttribute('data-ticket-id');
   if(id&&!state.crossed.includes(id))state.crossed.push(id);
  });
  const real=window.fetch;
  window.fetch=async (input,init)=>{
   const path=decodeURIComponent(String(input));
   if(path.includes('/api/tickets/')&&path.endsWith('/workspace'))state.records.push(path);
   if(path.includes('/api/conversation/backends')&&init?.method==='POST'){
    const entry:any={id:JSON.parse(String(init.body)).ticket_id,start:performance.now()};
    state.models.push(entry);
    const response=await real(input,init);
    await new Promise(resolve=>setTimeout(resolve,4100));
    entry.end=performance.now();entry.status=response.status;
    return response;
   }
   return real(input,init);
  }
 });
 const rows=await rail.evaluateAll(links=>links.map(a=>{const r=a.getBoundingClientRect();return {x:r.left+40,y:r.top+r.height/2,id:a.getAttribute('data-ticket-id')}}));
 console.log(rows);
 for(const row of rows.filter(r=>!ids.slice(0,2).includes(r.id!)))await page.mouse.move(row.x,row.y);
 await page.mouse.move(900,40);
 await page.waitForTimeout(300);
 const state=()=>page.evaluate(()=>(window as any).proof);
 console.log('cross',await state());
 expect((await state()).crossed).toHaveLength(13);
 expect((await state()).models).toHaveLength(0);
 expect((await state()).records).toHaveLength(0);
 const results=[];
 for(let i=0;i<2;i++){
  const id=ids[i];
  const row=page.locator('.board-workspace-left a[data-ticket-id="'+id+'"]');
  if(!i)await row.hover();else await row.focus();
  await page.waitForFunction(id=>(window as any).proof.records.some((r:string)=>r.includes(id)),id,{timeout:5000});
  if(!i)await page.waitForFunction(id=>(window as any).proof.models.some((r:any)=>r.id===id),id,{timeout:5000});
  let start=await page.evaluate(()=>performance.now());
  await row.click();
  const label=page.locator('[data-ticket-section="'+id+'"] [data-worker-live-card] .step-heading .page-meta');
  if(i){
   await expect(label).toHaveText('Waiting');
   await page.waitForFunction(id=>(window as any).proof.models.some((r:any)=>r.id===id),id,{timeout:5000});
   start=await page.evaluate(()=>performance.now());
   await post(server,'/api/test/signals/notebook1/start');
  }
  await expect(label).toHaveText('Working');
  await expect(label).toBeVisible();
  const ms=Math.round(await page.evaluate(()=>performance.now())-start);
  await page.waitForTimeout(300);
  await page.screenshot({path:out+'-'+i+'.png'});
  const reads=(await state()).models.filter((m:any)=>m.id===id);
  console.log(mode,i,ms,reads);
  expect(reads).toHaveLength(1);
  expect(reads[0].end).toBeUndefined();
  await page.waitForFunction(id=>(window as any).proof.models.some((m:any)=>m.id===id&&m.end),id,{timeout:7000});
  const done=(await state()).models.filter((m:any)=>m.id===id);
  expect(done).toHaveLength(1);
  expect(done[0].status).toBe(200);
  results.push({event:i?'Worker start':'Open',ms,models:done.length,delay:Math.round(done[0].end-done[0].start)});
 }
 writeFileSync(out+'.json',JSON.stringify({mode,crossed:13,fullReads:0,results}));
 }finally{console.log(await page.evaluate(()=>(window as any).proof).catch(()=>null));await page.screenshot({path:out+'-last.png'}).catch(()=>{});await desktop?.app.close()}
});
