import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('./panel.js',import.meta.url),'utf8');
test('tab navigation and window focus do not trigger project reads',()=>{
 const navigation=source.slice(source.indexOf('function navigate(view)'),source.indexOf('function navButton('));
 assert.doesNotMatch(navigation,/refreshLocal|inspect\(/);
 assert.doesNotMatch(source,/addEventListener\('focus'|function refreshLocal/);
 assert.match(source,/async function refresh\(\)\{\s*await inspect\(\)/);
});
test('push always opens required description before submit including clean worktrees',()=>{
 assert.match(source,/const composing=canPush&&drafts.has\(formKey\)/);
 const action=source.slice(source.indexOf('const pushButton='),source.indexOf('pushButton.disabled'));
 assert.match(action,/drafts.set\(formKey,'open'\)/);assert.doesNotMatch(action,/submit\(\)|if\(hasChanges\)/);
 assert.match(source,/if\(!msg.value.trim\(\)\)throw new Error\('请填写提交说明。'\)/);
 assert.match(source,/const description=msg.value.trim\(\)/);
 assert.match(source,/else if\(composing\)/);
});
test('successful push has no deployment shortcut and describes no-change semantics',()=>{
 assert.doesNotMatch(source,/前往发布 dev/);
 assert.match(source,/不创建空提交；提交说明不会改写已有提交/);
});
