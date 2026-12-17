import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createTemporaryReleaseClient,createTemporaryReleaseTransport} from './temporary-release-client.js';
import {DEFAULT_RELEASE_PROFILE} from './release-profile.js';
function profile(){const p=structuredClone(DEFAULT_RELEASE_PROFILE);for(const key of Object.keys(p.baseImages))p.baseImages[key]='reviewed/image@sha256:'+'a'.repeat(64);return p;}
const p=profile();
const host={...p.target,auth:'key',proxyJump:[]};
async function exercise(response,pattern){
 const transport=createTemporaryReleaseTransport({port:1,team:true,bridge:async path=>path.endsWith('/hosts')?{hosts:[host]}:response});
 const client=createTemporaryReleaseClient({profile:p,team:true,getUser:async()=>({name:'成员'}),transport});
 try{await assert.rejects(client.overview(),error=>{assert.match(error.message,pattern);assert.doesNotMatch(error.message,/PASSWORD_SECRET|TOKEN_SECRET/);return true;});}finally{client.close();}
}
test('incompatible exec response explains SSH dependency rather than server failure',()=>exercise({unknown:'TOKEN_SECRET'},/接口响应不兼容.*0.4.21/));
test('missing exit code explicitly asks to update and reconcile',()=>exercise({result:{stdout:'{}'}},/退出码.*0.4.21/));
test('timeout, truncation and remote exit are distinct safe diagnostics',async()=>{
 await exercise({result:{stdout:'PASSWORD_SECRET',exitCode:0,timedOut:true}},/执行超时/);
 await exercise({result:{stdout:'PASSWORD_SECRET',exitCode:0,truncated:true}},/输出被截断/);
 await exercise({result:{stdout:'PASSWORD_SECRET',stderr:'TOKEN_SECRET',exitCode:1}},/退出码 1/);
});
test('host alias mismatch survives client error wrapper',async()=>{
 const transport=createTemporaryReleaseTransport({port:1,team:true,bridge:async()=>({hosts:[{...host,alias:'other'}]})});
 const client=createTemporaryReleaseClient({profile:p,team:true,getUser:async()=>({name:'成员'}),transport});
 try{await assert.rejects(client.overview(),/SSH 主机别名 xian-oa-test 未配置或重复/);}finally{client.close();}
});
test('unknown transport errors stay private',async()=>{
 const client=createTemporaryReleaseClient({profile:p,team:true,getUser:async()=>({name:'成员'}),transport:async()=>{throw Error('PASSWORD_SECRET');}});
 try{await assert.rejects(client.overview(),e=>!e.message.includes('PASSWORD_SECRET'));}finally{client.close();}
});
for(const status of [403,404,500])test('HTTP '+status+' has actionable safe diagnostic',async()=>{
 const server=http.createServer((req,res)=>{res.writeHead(status);res.end('PASSWORD_SECRET');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const transport=createTemporaryReleaseTransport({team:true,port:server.address().port});
 const client=createTemporaryReleaseClient({profile:p,team:true,getUser:async()=>({name:'成员'}),transport});
 try{await assert.rejects(client.overview(),e=>{assert.match(e.message,new RegExp('HTTP '+status));assert.doesNotMatch(e.message,/PASSWORD_SECRET/);return true;});}finally{client.close();await new Promise(resolve=>server.close(resolve));}
});
