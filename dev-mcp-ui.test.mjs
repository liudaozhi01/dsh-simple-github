import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const sourceRoot = process.env.DEV_MCP_TEST_SOURCE ? pathToFileURL(resolve(process.env.DEV_MCP_TEST_SOURCE) + '/') : new URL('.', import.meta.url);
const { mount } = await import(new URL('panel.js', sourceRoot));

// Adapted from the existing remote-release-ui fixture: logic only, not visual acceptance.
class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.style = {}; this.textContent = ''; }
  append(...nodes) { this.children.push(...nodes); } replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); } querySelectorAll() { return []; }
}
const all = node => [node, ...node.children.flatMap(all)];
const tick = () => new Promise(resolve => setImmediate(resolve));
const HEAD = 'a'.repeat(40), MCP_HEAD = 'b'.repeat(40);
const MCP_IMAGE = 'sha256:' + 'c'.repeat(64), BUNDLE_SHA = 'd'.repeat(64);
async function fixture(exercise, { confirmed = true, jobs = [], planError } = {}) {
  const old = { document: globalThis.document, fetch: globalThis.fetch, confirm: globalThis.confirm, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const calls = [], confirmations = [], timers = new Map(); let next = 0, dispose;
  globalThis.document = { createElement: tag => new Element(tag) };
  globalThis.confirm = text => { confirmations.push(text); return confirmed; };
  globalThis.setTimeout = (fn, ms) => { timers.set(++next, { fn, ms }); return next; };
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body && JSON.parse(options.body); calls.push({ url, body });
    if (planError && url.endsWith('/docker-plan')) return { ok: false, status: 503, json: async () => ({ error: planError }) };
    const data = url.endsWith('/status') ? { csrfToken: 'csrf', user: { name: '刘道志', login: 'test-login' }, project: { repository: 'ssal-team/XiAN-OA', branch: 'dev' }, oaDeploymentAvailable: true }
      : url.endsWith('/docker-overview') ? { jobs, releaseId: 'dev-release' }
      : url.endsWith('/docker-plan') || url.endsWith('/docker-restore') || url.endsWith('/docker-promote') ? { planId: 'plan-one', head: HEAD, deploymentMode: 'oa-only', capabilities: { oaOnlyRelease: 1 } }
      : url.endsWith('/docker-progress') ? { progress: { state: 'idle' } }
      : url.endsWith('/update-check') ? { available: false }
      : { jobId: 'new-job', environment: 'dev', status: 'pending', head: HEAD };
    return { ok: true, json: async () => data };
  };
  const root = new Element('root');
  const node = label => { const found = all(root).find(value => value.textContent === label); assert.ok(found, 'missing ' + label); return found; };
  const click = async label => { const target = node(label); assert.notEqual(target.disabled, true, 'disabled ' + label); target.onclick(); await tick(); await tick(); };
  try {
    dispose = mount(root); await tick(); await tick(); await click('远程部署');
    await exercise({ root, calls, confirmations, node, click, setJobs: nextJobs => { jobs = nextJobs; } });
  } finally { dispose?.(); assert.equal(timers.size, 0); Object.assign(globalThis, old); }
}

function oaWarning(text) {
  assert.match(text, /仅(?:发布|恢复) OA 前端和后端/); assert.match(text, /MCP 暂停/); assert.doesNotMatch(text, /重启|令牌/);
}
test('dev publish confirms OA-only release without MCP restart', () => fixture(async ({ click, calls, confirmations }) => {
  await click('发布 dev'); assert.equal(confirmations[0],'确认发布到开发环境？\n数据库变更无法随程序回退。');
  assert.equal(Object.hasOwn(calls.find(call => call.url.endsWith('/docker-start')).body, 'mcpRestartAccepted'), false);
}));
for (const planError of ['服务器尚不支持 OA 独立发布，请管理员升级受控发布入口并完成迁移；本次未上传源码或提交任务。', '检测到遗留 MCP 服务配置，请管理员先完成 OA 独立发布迁移，再重新检查。']) {
  test('dev shows release plan refusal without confirmation or start: ' + planError, () => fixture(async ({ root, click, calls, confirmations }) => {
    await click('发布 dev');
    assert.ok(all(root).some(node => node.textContent.includes(planError)));
    assert.equal(calls.filter(call => call.url.endsWith('/docker-start')).length, 0);
    assert.deepEqual(confirmations, []);
  }, { planError }));
}
test('cancelled dev publish never submits', () => fixture(async ({ click, calls, confirmations }) => {
  await click('发布 dev'); assert.equal(confirmations[0],'确认发布到开发环境？\n数据库变更无法随程序回退。');
  assert.equal(calls.filter(call => call.url.endsWith('/docker-start')).length, 0);
}, { confirmed: false }));
const historical = { jobId: 'old-job', environment: 'dev', status: 'delivered', head: HEAD, createdAt: 1,
  images: { api: 'sha256:' + 'e'.repeat(64), web: 'sha256:' + 'f'.repeat(64), mcp: MCP_IMAGE },
  mcp: { deploymentMode: 'compose', imageId: MCP_IMAGE, bundleSha256: BUNDLE_SHA, head: HEAD, status: 'verified', reconnectRequired: true, authAcceptance: 'pending-reconnect' } };
test('dev restore confirms OA-only restore from historical three-image snapshot', () => fixture(async ({ click, calls, confirmations }) => {
  await click('恢复到此版本'); oaWarning(confirmations[0]); assert.match(confirmations[0], /恢复/);
  assert.equal(Object.hasOwn(calls.find(call => call.url.endsWith('/docker-start')).body, 'mcpRestartAccepted'), false);
}, { jobs: [historical] }));
test('cancelled dev restore never submits', () => fixture(async ({ click, calls, confirmations }) => {
  await click('恢复到此版本'); oaWarning(confirmations[0]);
  assert.equal(calls.filter(call => call.url.endsWith('/docker-start')).length, 0);
}, { confirmed: false, jobs: [historical] }));
test('test publication does not restart dev MCP or forward its confirmation', () => fixture(async ({ click, calls, confirmations }) => {
  await click('发布 test'); assert.doesNotMatch(confirmations[0], /MCP/);
  assert.equal(Object.hasOwn(calls.find(call => call.url.endsWith('/docker-start')).body, 'mcpRestartAccepted'), false);
}));
test('test restore does not restart dev MCP or forward its confirmation', () => fixture(async ({ click, calls, confirmations }) => {
  await click('恢复到此版本'); assert.doesNotMatch(confirmations[0], /MCP/);
  assert.equal(Object.hasOwn(calls.find(call => call.url.endsWith('/docker-start')).body, 'mcpRestartAccepted'), false);
}, { jobs: [{ ...historical, environment: 'test' }] }));
test('partial MCP failure displays separate version, reconnect and pending auth without success', () => fixture(async ({ root }) => {
  const text = all(root).map(node => node.textContent).join('\n');
  const versionFact = all(root).find(node => node.children.some(child => child.textContent === 'MCP 版本'));
  assert.ok(versionFact?.children.some(child => child.textContent === MCP_HEAD.slice(0, 12)), 'MCP version remains a separately labelled fact');
  const statusFact = all(root).find(node => node.children.some(child => child.textContent === 'MCP 状态'));
  assert.ok(statusFact?.children.some(child => child.textContent === '结果待核对'), 'MCP uncertain state remains separately labelled');
  assert.match(text, /重新(?:登录)?连接/); assert.match(text, /不包含登录后的业务验收/);
  assert.doesNotMatch(text, /dev · 部署成功/);
  assert.equal(all(root).some(node => node.tagName === 'progress' && node.value === 100), false);
}, { jobs: [{ jobId: 'partial-job', environment: 'dev', status: 'uncertain', stage: 'mcp-health', head: HEAD, createdAt: 2, images: { ...historical.images }, mcp: { ...historical.mcp, head: MCP_HEAD, status: 'uncertain', reconnectRequired: true, authAcceptance: 'pending-reconnect' } }] }));
test('MCP UI reads explicit component fields and retains uncertain result semantics', async () => {
  const source = await readFile(new URL('panel.js', sourceRoot), 'utf8');
  for (const field of ['reconnectRequired', 'authAcceptance', 'mcp', 'deploymentMode', 'imageId', 'bundleSha256']) assert.ok(source.includes(field), 'missing explicit field ' + field);
  assert.doesNotMatch(source, /mcpRestartAccepted/); assert.match(source, /结果待核对/);
});

test('delivered job already in history keeps its appended MCP status and reconnect instructions', () => fixture(async ({ root }) => {
  const record = all(root).find(node => node.children.some(child => child.textContent === '最近任务记录'));
  assert.ok(record, 'delivered history record must be appended, not merely constructed');
  const facts = all(record);
  const version = facts.find(node => node.children.some(child => child.textContent === 'MCP 版本'));
  assert.ok(version?.children.some(child => child.textContent === HEAD.slice(0, 12)));
  assert.ok(facts.some(node => node.textContent === '运行版本已核验'));
  assert.ok(facts.some(node => /原连接令牌已失效.*重新(?:登录)?连接/.test(node.textContent)));
  assert.ok(facts.some(node => /不包含登录后的业务验收/.test(node.textContent)));
}, { jobs: [historical] }));

test('verified no-change Compose release never claims connection tokens expired', () => fixture(async ({ root, node }) => {
  assert.notEqual(node('恢复到此版本').disabled, true);
  const text = all(root).map(node => node.textContent).join('\n');
  assert.match(text, /运行版本已核验/);
  assert.doesNotMatch(text, /原连接令牌已失效|原连接令牌可能失效/);
  const record = all(root).find(node => node.className === 'sg-operation-entry');
  const recordText = all(record).map(node => node.textContent).join('\n');
  assert.match(recordText, /不包含登录后的业务验收；请核对 MCP 专用会话/);
  assert.doesNotMatch(recordText, /重新连接后|重新登录连接/);
}, { jobs: [{ ...historical, mcp: { ...historical.mcp, reconnectRequired: false } }] }));

const unpairedSnapshots = [
  ['old user-service snapshot', { head: HEAD, status: 'verified', reconnectRequired: true, authAcceptance: 'pending-reconnect' }],
  ['wrong deployment mode', { ...historical.mcp, deploymentMode: 'systemd' }],
  ['missing deployment mode', { ...historical.mcp, deploymentMode: undefined }],
  ['missing bundle digest', { ...historical.mcp, bundleSha256: undefined }],
  ['invalid bundle digest', { ...historical.mcp, bundleSha256: 'not-a-digest' }],
  ['different source commit', { ...historical.mcp, head: MCP_HEAD }],
  ['different image identity', { ...historical.mcp, imageId: 'sha256:' + '9'.repeat(64) }],
  ['missing image identity', { ...historical.mcp, imageId: undefined }],
  ['unverified image', { ...historical.mcp, status: 'uncertain' }],
];
for (const [reason, mcp] of unpairedSnapshots) test('OA restore does not depend on historical MCP metadata: ' + reason, () => fixture(async ({ root, click, calls, confirmations }) => {
  assert.equal(all(root).filter(node=>node.className==='sg-operation-entry').length,1);
  assert.ok(all(root).some(node => node.textContent === '旧版记录／配套待核对'));
  await click('恢复到此版本'); oaWarning(confirmations[0]);
  assert.deepEqual(calls.find(call => call.url.endsWith('/docker-start')).body, { planId: 'plan-one', confirmation: true, databaseRiskAccepted: true });
}, { jobs: [{ ...historical, mcp }] }));

const oaJob = { jobId: 'oa-job', environment: 'dev', status: 'delivered', head: HEAD, deploymentMode: 'oa-only',
  images: { api: historical.images.api, web: historical.images.web } };
test('older failure remains in operation log, not in deployment results after a later success',()=>fixture(async({root,click,setJobs})=>{
  const failure={...oaJob,jobId:'prior',createdAt:1,status:'failed',stage:'building',errorSummary:'旧任务构建失败'};
  setJobs([failure]);await click('远程部署');
  const remote=()=>all(root).find(n=>n.attributes['data-view']==='remote');
  assert.ok(all(remote()).some(n=>n.textContent==='旧任务构建失败'));
  setJobs([{...oaJob,createdAt:2},failure]);await click('远程部署');
  assert.ok(!all(remote()).some(n=>n.textContent==='旧任务构建失败'||n.textContent==='恢复到此版本'));
  await click('操作记录');const old=all(root).find(n=>n.sgDisclosureKey==='operation-prior');
  assert.equal(old.open,false);assert.ok(all(old).some(n=>n.textContent==='旧任务构建失败'));
  assert.ok(!all(old).some(n=>n.textContent==='恢复到此版本'));
}));
test('successful release shows the environment first, keeping its technical record collapsed', () => fixture(async ({ root }) => {
  const remote=all(root).find(n=>n.attributes['data-view']==='remote');
  assert.ok(all(remote).some(n=>n.textContent==='开发环境发布成功'));
  assert.ok(!all(remote).some(n=>/发布规则|任务详情|MCP 暂停/.test(n.textContent)));
}, { jobs: [oaJob] }));
test('a failed release keeps diagnosis and copying visible above the environment, even when a later refresh fails', () => fixture(async ({ root, click }) => {
  const remote = () => all(root).find(n => n.attributes['data-view'] === 'remote');
  const visible = node => node.tagName === 'details' && !node.open ? [] : [node, ...node.children.flatMap(visible)];
  const items = visible(remote()).map(n => n.textContent);
  assert.ok(items.includes('开发环境发布失败'));assert.ok(items.includes('构建失败：类型不匹配'));
  assert.ok(items.indexOf('构建失败：类型不匹配') < items.indexOf('发布 dev'));
  assert.ok(items.includes('复制排查信息'));
  assert.ok(!items.includes('任务编号'));
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => url.endsWith('/docker-overview') ? { ok:false, status:503, json:async()=>({ error:'环境检查失败' }) } : original(url,options);
  await click('远程部署');
  assert.ok(visible(remote()).some(n => n.textContent.includes('环境检查失败')));
  assert.ok(visible(remote()).some(n => n.textContent === '构建失败：类型不匹配'));
}, { jobs: [{ ...oaJob, status: 'failed', stage: 'building', errorSummary: '构建失败：类型不匹配' }] }));
test('OA-only two-image release shows OA success and restores without MCP', () => fixture(async ({ root, click, calls, confirmations }) => {
  const text = all(root).map(node => node.textContent).join('\n');
  assert.match(text, /dev · OA 部署成功/); assert.match(text, /MCP 暂停/);
  assert.doesNotMatch(text, /配套验收|运行版本已核验|MCP 状态|仅系统（旧记录）/);
  await click('恢复到此版本'); oaWarning(confirmations[0]);
  assert.deepEqual(calls.find(call => call.url.endsWith('/docker-start')).body, { planId: 'plan-one', confirmation: true, databaseRiskAccepted: true });
}, { jobs: [oaJob] }));

for (const key of ['api', 'web']) test('missing OA ' + key + ' image prevents even programmatic restore', () => fixture(async ({ node, calls }) => {
  assert.equal(node('恢复到此版本').disabled, true);
  node('恢复到此版本').onclick(); await tick(); await tick();
  assert.equal(calls.filter(call => call.url.endsWith('/docker-restore') || call.url.endsWith('/docker-start')).length, 0);
}, { jobs: [{ ...historical, images: { ...historical.images, [key]: undefined } }] }));

const uncertain = { jobId: 'uncertain-job', environment: 'dev', status: 'uncertain', head: MCP_HEAD, createdAt: 2,
  activity: { state: 'interrupted' }, images: { ...historical.images }, mcp: { ...historical.mcp, head: MCP_HEAD, status: 'uncertain', reconnectRequired: true, authAcceptance: 'pending-reconnect' } };
test('latest inactive uncertain MCP blocks new dev publish, but permits explicit restore and test', () => fixture(async ({ root, node, click, calls }) => {
  assert.equal(node('发布 dev').disabled, true);
  assert.notEqual(node('发布 test').disabled, true);
  assert.notEqual(node('恢复到此版本').disabled, true);
  assert.ok(all(root).some(node => /上次切换结果待核对.*请勿重复发布/.test(node.textContent)));
  // Even a direct event invocation must not bypass the disabled state guard.
  node('发布 dev').onclick(); await tick(); await tick();
  assert.equal(calls.filter(call => call.url.endsWith('/docker-plan') || call.url.endsWith('/docker-start')).length, 0);
  await click('恢复到此版本');
  assert.equal(calls.filter(call => call.url.endsWith('/docker-restore')).length, 1);
  assert.equal(calls.filter(call => call.url.endsWith('/docker-start')).length, 1);
}, { jobs: [uncertain, historical] }));

test('a later verified success clears the previous uncertain MCP new-publish block', () => fixture(async ({ root, node, click, setJobs, calls }) => {
  assert.equal(node('发布 dev').disabled, true);
  setJobs([{ ...historical, jobId: 'later-success', createdAt: 3 }, uncertain, historical]);
  await click('刷新记录');
  assert.notEqual(node('发布 dev').disabled, true);
  assert.notEqual(node('发布 test').disabled, true);
  assert.equal(all(root).some(node => /上次切换结果待核对.*请勿重复发布/.test(node.textContent)), false);
  await click('发布 dev');
  assert.equal(calls.filter(call => call.url.endsWith('/docker-plan')).length, 1);
  assert.equal(calls.filter(call => call.url.endsWith('/docker-start')).length, 1);
}, { jobs: [uncertain, historical] }));

test('release history pages by five, refresh resets to the first page',()=>fixture(async({root,click})=>{
 await click('操作记录');
 const ids=()=>all(root).filter(n=>n.className==='sg-operation-entry').map(n=>n.sgDisclosureKey);
 assert.equal(ids().length,5);assert.equal(ids()[0],'operation-id0');
 await click('下一页');assert.deepEqual(ids(),['operation-id5']);
 await click('上一页');assert.equal(ids()[0],'operation-id0');
 await click('下一页');await click('刷新记录');assert.equal(ids()[0],'operation-id0');
},{jobs:Array.from({length:6},(_,i)=>({...oaJob,jobId:'id'+i}))}));
