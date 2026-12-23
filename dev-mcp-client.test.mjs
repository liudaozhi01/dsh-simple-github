import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const sourceRoot = process.env.DEV_MCP_TEST_SOURCE ? pathToFileURL(resolve(process.env.DEV_MCP_TEST_SOURCE) + '/') : new URL('.', import.meta.url);
const { createTemporaryReleaseClient } = await import(new URL('temporary-release-client.js', sourceRoot));
const { DEFAULT_RELEASE_PROFILE } = await import(new URL('release-profile.js', sourceRoot));

// Real exported client with injected source and transport: no network, SSH or writes.
const HEAD = 'a'.repeat(40);
function fixture(t, { capability = 2, deploymentMode = 'compose', nestedMode = false, team = true, projectId, startFailure = false } = {}) {
  const profile = structuredClone(DEFAULT_RELEASE_PROFILE);
  for (const key of Object.keys(profile.baseImages)) profile.baseImages[key] = 'reviewed/image@sha256:' + 'b'.repeat(64);
  const calls = [], sources = []; let cleaned = 0;
  const client = createTemporaryReleaseClient({ profile, team, projectId,
    getUser: async () => ({ name: profile.allowedNames.dev[0] }),
    source: {
      async resolve(input) { sources.push(['resolve', input]); return { ...input, head: HEAD }; },
      async prepare(input) { sources.push(['prepare', input]); return { path: '/tmp/never-read-source.tar', sha256: 'c'.repeat(64), size: 10, cleanup: async () => { cleaned++; } }; },
    },
    transport: async request => {
      calls.push(request); const { action, body } = request;
      const identity = projectId ? { deploymentProjectId: projectId, deploymentProtocolVersion: 1, deploymentRepository: profile.repository, deploymentBranch: profile.branch } : {};
      if (action === 'overview') return { ...identity, jobs: [], releaseId: null };
      if (['check', 'restore', 'promote'].includes(action)) return { ...identity, planId: action + '-plan', environment: action === 'check' ? 'dev' : action === 'promote' ? 'test' : body.environment,
        ...(action === 'restore' ? { operation: 'restore' } : {}), remote: { repository: profile.repository, branch: profile.branch, head: HEAD }, expiresAt: Date.now() / 1000 + 300,
        ...(action === 'promote' ? { images: { api: 'sha256:' + 'd'.repeat(64), web: 'sha256:' + 'e'.repeat(64) } } : {}),
        ...(capability === null ? {} : { capabilities: { devMcpRelease: capability, ...(nestedMode ? { deploymentMode } : {}) } }),
        ...(deploymentMode === null || nestedMode ? {} : { deploymentMode }),
      };
      if (action === 'start' && startFailure) throw Error('private remote failure');
      return { ...identity, jobId: 'job-one', status: 'pending' };
    },
  });
  t.after(() => client.close());
  return { client, calls, sources, cleaned: () => cleaned };
}
const confirmation = (planId, extra = {}) => ({ planId, confirmation: true, databaseRiskAccepted: true, ...extra });
const notSubmitted = error => error.code === 'RELEASE_NOT_SUBMITTED' && error.submissionAttempted === false;

for (const capability of [null, false, true, 0, 1, '1', '2', {}]) test('legacy dev rejects unsupported MCP capability ' + JSON.stringify(capability), async t => {
  const f = fixture(t, { capability });
  await assert.rejects(f.client.check(), /MCP|升级|入口/);
  await assert.rejects(f.client.start(confirmation('check-plan', { mcpRestartAccepted: true })), notSubmitted);
  assert.equal(f.sources.filter(x => x[0] === 'prepare').length, 0);
  assert.equal(f.calls.filter(x => x.action === 'start').length, 0);
});

for (const options of [{ deploymentMode: null }, { deploymentMode: 'systemd' }, { deploymentMode: 'Compose' }, { nestedMode: true }]) {
  for (const operation of ['check', 'restore']) test('legacy dev ' + operation + ' rejects non-top-level Compose contract ' + JSON.stringify(options), async t => {
    const f = fixture(t, options);
    await assert.rejects(operation === 'check' ? f.client.check() : f.client.restore({ environment: 'dev', jobId: 'old-job' }), /MCP|Compose|升级|入口/);
    await assert.rejects(f.client.start(confirmation(operation + '-plan', { mcpRestartAccepted: true })), notSubmitted);
    assert.equal(f.sources.filter(x => x[0] === 'prepare').length, 0);
    assert.equal(f.calls.filter(x => x.action === 'start').length, 0);
  });
}

test('legacy dev requires literal restart acknowledgement before preparing or submitting source', async t => {
  for (const value of [undefined, false, 1, 'true', null]) {
    const f = fixture(t); const plan = await f.client.check();
    await assert.rejects(f.client.start(confirmation(plan.planId, value === undefined ? {} : { mcpRestartAccepted: value })), notSubmitted);
    assert.equal(f.sources.filter(x => x[0] === 'prepare').length, 0);
    assert.equal(f.calls.filter(x => x.action === 'start').length, 0);
  }
});

test('legacy dev sends explicit restart acceptance and prepares the same locked commit once', async t => {
  const f = fixture(t); const plan = await f.client.check();
  await f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true }));
  assert.deepEqual(f.calls.find(x => x.action === 'start').body, confirmation(plan.planId, { mcpRestartAccepted: true }));
  assert.equal(f.sources.find(x => x[0] === 'prepare')[1].head, HEAD); assert.equal(f.cleaned(), 1);
  await assert.rejects(f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true })), notSubmitted);
  assert.equal(f.calls.filter(x => x.action === 'start').length, 1);
});

for (const capability of [null, 1]) test('legacy dev restore rejects old server capability ' + capability + ' without any source preparation or start', async t => {
  const f = fixture(t, { capability });
  await assert.rejects(f.client.restore({ environment: 'dev', jobId: 'old-job' }), /MCP|升级|入口/);
  await assert.rejects(f.client.start(confirmation('restore-plan', { mcpRestartAccepted: true })), notSubmitted);
  assert.deepEqual(f.sources, []); assert.equal(f.calls.filter(x => x.action === 'start').length, 0);
});

test('legacy dev restore requires acknowledgement then forwards it without source', async t => {
  const f = fixture(t); const plan = await f.client.restore({ environment: 'dev', jobId: 'old-job' });
  await assert.rejects(f.client.start(confirmation(plan.planId)), notSubmitted);
  await f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true }));
  const start = f.calls.find(x => x.action === 'start');
  assert.equal(start.body.mcpRestartAccepted, true); assert.equal(start.bundle, undefined); assert.deepEqual(f.sources, []);
});

for (const operation of ['promotion', 'restore']) test('test ' + operation + ' retains contract without dev MCP capability', async t => {
  const f = fixture(t, { capability: null, deploymentMode: null });
  const plan = operation === 'promotion' ? await f.client.promotion({ releaseId: 'old-job' }) : await f.client.restore({ environment: 'test', jobId: 'old-job' });
  if (operation === 'promotion') assert.deepEqual(plan.images, { api: 'sha256:' + 'd'.repeat(64), web: 'sha256:' + 'e'.repeat(64) });
  await assert.rejects(f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true })), notSubmitted);
  await f.client.start(confirmation(plan.planId));
  const start = f.calls.find(x => x.action === 'start'); assert.deepEqual(start.body, confirmation(plan.planId)); assert.equal(start.bundle, undefined); assert.deepEqual(f.sources, []);
});

for (const options of [{ team: false }, { projectId: 'another-app' }]) test('non-legacy client remains compatible: ' + JSON.stringify(options), async t => {
  const f = fixture(t, { capability: null, deploymentMode: null, ...options }); const plan = await f.client.check();
  await assert.rejects(f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true })), notSubmitted);
  await f.client.start(confirmation(plan.planId));
  assert.deepEqual(f.calls.find(x => x.action === 'start').body, confirmation(plan.planId));
});

test('lost dev start reply never claims not-submitted or retries after cleanup', async t => {
  const f = fixture(t, { startFailure: true }); const plan = await f.client.check();
  await assert.rejects(f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true })), error => !notSubmitted(error) && !error.message.includes('private'));
  assert.equal(f.cleaned(), 1);
  await assert.rejects(f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true })), notSubmitted);
  assert.equal(f.calls.filter(x => x.action === 'start').length, 1);
});

test('caller cannot substitute MCP target, commit or service through start', async t => {
  for (const field of ['mcpTarget', 'mcpService', 'mcpHead', 'mcpDirectory']) {
    const f = fixture(t); const plan = await f.client.check();
    await assert.rejects(f.client.start(confirmation(plan.planId, { mcpRestartAccepted: true, [field]: 'untrusted' })), notSubmitted);
    assert.equal(f.calls.filter(x => x.action === 'start').length, 0); assert.equal(f.sources.filter(x => x[0] === 'prepare').length, 0);
  }
});
