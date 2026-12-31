import {generateKeyPairSync,sign} from 'node:crypto';
import {writeFileSync,readFileSync,mkdirSync,copyFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const keys=[0,1].map(()=>generateKeyPairSync('ed25519'));
writeFileSync('desktop/src/updates/linux_public_keys.json',JSON.stringify(keys.map(k=>k.publicKey.export({format:'der',type:'spki'}).toString('base64'))));
const temp=process.env.RUNNER_TEMP;
for(const n of [1,2,3]){
 const out=n===1?temp+'/packages':temp+'/feed/'+n;
 execFileSync(process.execPath,['desktop/scripts/build_linux.mjs','0.0.'+n,out],{stdio:'inherit'});
 if(n>1){
 const list=readFileSync(out+'/latest-linux.yml');
 writeFileSync(out+'/latest-linux.yml.sig',sign(null,list,keys[n===2?0:1].privateKey));
 }
}
