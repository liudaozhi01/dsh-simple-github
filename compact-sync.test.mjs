import test from 'node:test';
import assert from 'node:assert/strict';
import {mount} from './panel.js';
class Node {
 constructor(tagName){Object.assign(this,{tagName,children:[],style:{},textContent:''});}
 append(...nodes){this.children.push(...nodes)} replaceChildren(...nodes){this.children=nodes}
 setAttribute(k,v){this[k]=v} contains(){return false} querySelectorAll(){return []}
}
const tick=()=>new Promise(r=>setImmediate(r));
const visible=n=>n.hidden?[]:[n,...n.children.flatMap(visible)];
const changes=[{status:'M',path:'file.ts'}];
async function fixture(patch,exercise){
 const old=new Map(['document','fetch','localStorage','confirm'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));let dispose;
 try{
  const calls=[],answers=[],questions=[],root=new Node('root'),repo={directory:'/repo',branch:'dev',comparisonKnown:true,changes:[],...patch};
  globalThis.document={createElement:t=>new Node(t)};
  Object.defineProperty(globalThis,'localStorage',{value:{getItem:()=>'/repo'},configurable:true});
  globalThis.confirm=message=>{questions.push(message);return answers.shift()===true};
  const responses=[];
  globalThis.fetch=async url=>{
   calls.push(url);let data={available:false};
   if(url.endsWith('/inspect'))data={...repo};
   if(url.endsWith('/status'))data={user:{name:'成员'},project:{branch:'dev'}};
   if(url.endsWith('/push')){data=responses.shift();if(!data)throw new Error('No reply');repo.changes=[];repo.ahead=data.needsReview?1:0;}
   return {ok:true,json:async()=>data};
  };
  dispose=mount(root);await tick();
  const nodes=()=>visible(root),text=()=>nodes().map(n=>n.textContent),primary=()=>nodes().filter(n=>n.className?.includes('sg-sync-primary'));
  const click=async label=>{const n=nodes().find(n=>n.tagName==='button'&&n.textContent===label);assert.ok(n&&!n.disabled,label);await n.onclick();await tick()};
  await exercise({nodes,text,primary,click,answers,questions,calls,responses,repo});
 }finally{dispose?.();for(const [k,d] of old){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k]}}
}
for(const [label,patch,expected,button] of [
 ['clean',{},'本地与远端记录一致','同步最新代码'],['changed',{changes},'1 个文件待提交','提交并推送'],
 ['conflict',{changes:[{status:'UU',path:'shared.ts'}]},'有未解决的冲突','处理冲突'],['unknown',{comparisonKnown:false,changes},'远程状态待核对','同步最新代码'],
 ['other branch',{branch:'feature'},'当前不在 dev 分支','切换到 dev'],['behind',{behind:2},'2 个提交待同步','同步最新代码'],
 ['ahead',{ahead:3},'3 个提交待推送','推送代码'],['diverged',{ahead:1,behind:2},'本地和远端都有更新','检查并合并'],
 ['dirty behind',{changes,behind:2},'本地和远端都有更新','检查并合并']]){
 test('compact sync: '+label,()=>fixture(patch,async({nodes,text,primary,calls,click})=>{
  assert.ok(text().includes(expected),text().join('|'));assert.deepEqual(primary().map(n=>n.textContent),[button]);
  assert.ok(!nodes().some(n=>n.className?.includes('sg-push-action')));
  if(label==='conflict'){assert.ok(text().some(t=>t.includes('shared.ts')));await click(button);assert.equal(primary()[0].textContent,'重新检查')}
  if(label==='changed')assert.equal(nodes().find(n=>n.sgDisclosureKey==='changed-files').open,false);
  assert.ok(!calls.some(url=>/\/(push|sync-dev|docker-start)$/.test(url)));
 }));
}
for(const accept of [false,true])test('merge confirmation '+accept,()=>fixture({changes},async({click,nodes,answers,questions,responses,calls,primary,text})=>{
 await click('提交并推送');const input=()=>nodes().find(n=>n.sgDraftKey?.startsWith('commit:'));
 input().value='测试草稿';input().oninput();await click('取消');assert.equal(input(),undefined);
 await click('提交并推送');assert.equal(input().value,'测试草稿');assert.ok(text().some(t=>t.includes('未跟踪文件')));
 answers.push(true,accept);responses.push({ok:true,needsReview:true},{ok:true});await click('提交并推送到 dev');
 assert.equal(questions.length,2);assert.match(questions[1],/尚未推送/);assert.equal(calls.filter(url=>url.endsWith('/push')).length,accept?2:1);
 assert.equal(primary()[0].textContent,accept?'前往发布 dev':'推送代码');assert.ok(!calls.some(url=>url.endsWith('/docker-start')));
}));
test('uncertain push does not replay',()=>fixture({ahead:1},async({click,primary,calls,answers})=>{
 answers.push(true);await click('推送代码');assert.equal(primary()[0].textContent,'刷新');await click('刷新');assert.equal(calls.filter(url=>url.endsWith('/push')).length,1);
}));

test('persistent controls and read-only refresh when returning to code',()=>fixture({},async({nodes,click,repo,calls})=>{
 const buttons=()=>nodes().find(n=>n.className?.includes('sg-sync-bar')).children;
 assert.deepEqual(buttons().map(n=>n.textContent),['同步最新代码','提交并推送','刷新']);
 assert.equal(buttons()[1].disabled,true);
 await click('设置');repo.changes=changes;await click('代码同步');
 assert.equal(buttons()[1].disabled,false);assert.match(buttons()[1].className,/sg-sync-primary/);
 repo.changes=[{status:'UU',path:'conflict.ts'}];await click('刷新');
 assert.equal(buttons()[1].disabled,true);assert.equal(buttons()[0].disabled,true);
 assert.ok(!calls.some(url=>/\/(push|sync-dev|docker-start)$/.test(url)));
}));
