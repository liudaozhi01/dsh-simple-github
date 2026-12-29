import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService, runCommand } from './core.js';

for (const detail of ['TLS handshake timeout ghp_private', 'connection reset', 'HTTP 403 forbidden', 'HTTP 500 server failure']) {
  test(`identity failure does not mean logout: ${detail.split(' ')[0]}`, async () => {
    const calls=[];
    const service=createService({ghPath:'fixture-gh',command:async(_cmd,args)=>{calls.push(args);throw new Error(detail);}});
    try {
      const status=await service.route('status');
      assert.equal(status.user,null);
      assert.equal(status.ghAvailable,true);
      assert.match(status.authError,/核验/);
      assert.doesNotMatch(status.authError,/ghp_private|Sign in|未登录/);
      await assert.rejects(service.route('logout'),e=>e.status===503 && /核验/.test(e.message));
      assert.ok(calls.every(args=>args[0]==='api'));
    } finally {await service.close();}
  });
}
for (const detail of ['HTTP 401: Bad credentials', 'To get started with GitHub CLI, please run: gh auth login']) {
  test(`explicit missing authorization stays logged out: ${detail.split(':')[0]}`,async()=>{
    const service=createService({ghPath:'fixture-gh',command:async()=>{throw new Error(detail);}});
    try {const status=await service.route('status');assert.equal(status.user,null);assert.equal(status.authError,null);}
    finally {await service.close();}
  });
}
test('invalid identity response remains unverified and recovery requires fresh response',async()=>{
  let response='invalid json';
  const service=createService({ghPath:'fixture-gh',command:async()=>({stdout:response})});
  try {
    assert.match((await service.route('status')).authError,/信息无效/);
    response=JSON.stringify({login:'fixture',name:'Fixture'});
    const status=await service.route('status');assert.equal(status.user.login,'fixture');assert.equal(status.authError,null);
    response='{}';assert.equal((await service.route('status')).user,null);
  } finally {await service.close();}
});
test('push stops before staging, commit or network writes when identity lookup times out',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'github-auth-regression-'));
  const git=args=>runCommand('git',['-C',dir,...args]);
  const calls=[];
  try {
    await git(['init','-b','dev']);await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','initial']);
    await git(['remote','add','origin','https://github.com/ssal-team/XiAN-OA.git']);
    const service=createService({ghPath:'fixture-gh',command:async(cmd,args,opts)=>{
      calls.push({cmd,args});if(cmd==='fixture-gh')throw new Error('TLS handshake timeout');
      return runCommand(cmd,args,opts);
    }});
    try {
      const info=await service.inspect(dir);
      const expected=Object.fromEntries(['branch','repository','baseBranch','head','fingerprint'].map(key=>['expected'+key[0].toUpperCase()+key.slice(1),info[key]]));
      await assert.rejects(service.route('push',{directory:dir,...expected}),e=>e.status===503 && /核验/.test(e.message));
      assert.ok(!calls.some(c=>c.args.some(arg=>['add','commit','fetch','push','merge'].includes(arg))));
    } finally {await service.close();}
  } finally {await rm(dir,{recursive:true,force:true});}
});
test('panel distinguishes unknown state and does not claim successful login without verification',async()=>{
  const source=await readFile(new URL('./panel.js',import.meta.url),'utf8');
  assert.match(source,/state\.authError\?'登录状态待核验'/);
  assert.match(source,/if\(state\.authError\)\{account\.append/);
  assert.match(source,/authError:s\.authError\|\|null/);
  assert.match(source,/尚未确认有效账号/);
});
