import {flushSync} from 'react-dom';

const GROUP=3;

const waiting=new Map<HTMLElement,()=>void>();
let frame=0;

function rank(host:HTMLElement):number{
 const box=host.getBoundingClientRect();
 return (box.bottom>0&&box.top<innerHeight?0:1e6)+box.top;
}

function drain(){
 frame=0;
 const order=[...waiting.keys()].map(host=>[rank(host),host] as const).sort((a,b)=>a[0]-b[0]).slice(0,GROUP);
 for(const [,host] of order){const run=waiting.get(host)!;waiting.delete(host);flushSync(run);}
 if(waiting.size)frame=requestAnimationFrame(drain);
}

export function drawInTurn(host:HTMLElement,draw:()=>void){
 waiting.set(host,draw);
 if(!frame)frame=requestAnimationFrame(drain);
}

export function forgetDraw(host:HTMLElement){waiting.delete(host);}
