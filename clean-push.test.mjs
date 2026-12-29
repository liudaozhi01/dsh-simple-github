import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createService,runCommand,FIXED_REPOSITORY} from './core.js';
test('clean branch enables push without removing safety gates',async()=>{
 const source=await readFile(new URL('./panel.js',import.meta.url),'utf8');
 assert.match(source,/const canPush=onDev&&!hasConflict&&!needsCheck&&known&&behind===0;/);
 assert.match(source,/pushButton\.disabled \|\|= !ready/);
 assert.match(source,/const ready=canPush&&!composing&&!locked/);
 assert.match(source,/不创建空提交/);
});
test('clean fully synchronized branch can push without creating an empty commit',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'clean-push-'));
 const git=args=>runCommand('git',['-C',dir,...args]);const calls=[];
 try{
  await git(['init','-b','dev']);await git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','initial']);
  await git(['remote','add','origin','https://github.com/'+FIXED_REPOSITORY+'.git']);
  const head=(await git(['rev-parse','HEAD'])).stdout.trim();await git(['update-ref','refs/remotes/origin/dev',head]);
  const service=createService({ghPath:'fixture-gh',command:async(cmd,args,opts)=>{
   calls.push({cmd,args});
   if(cmd==='fixture-gh')return {stdout:JSON.stringify(args[0]==='api'?{login:'fixture'}:{nameWithOwner:FIXED_REPOSITORY,defaultBranchRef:{name:'main'}})};
   if(args.includes('fetch')||args.includes('push'))return {stdout:''};
   return runCommand(cmd,args,opts);
  }});
  try{
   const info=await service.inspect(dir);assert.equal(info.isClean,true);assert.equal(info.ahead,0);assert.equal(info.behind,0);
   const expected=Object.fromEntries(['branch','repository','baseBranch','head','fingerprint'].map(key=>['expected'+key[0].toUpperCase()+key.slice(1),info[key]]));
   const result=await service.route('push',{directory:dir,...expected,message:'推送当前分支',confirmedSelfTest:true});
   assert.deepEqual(result,{ok:true});assert.equal((await git(['rev-parse','HEAD'])).stdout.trim(),head);
   assert.ok(calls.some(c=>c.args.includes('fetch')));assert.ok(calls.some(c=>c.args.includes('push')));
   assert.ok(!calls.some(c=>!c.args.includes('worktree')&&(c.args.includes('commit')||c.args.includes('add'))));
  }finally{await service.close();}
 }finally{await rm(dir,{recursive:true,force:true});}
});
