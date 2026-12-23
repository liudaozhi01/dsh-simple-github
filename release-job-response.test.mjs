import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTemporaryReleaseClient, createTemporaryReleaseTransport } from './temporary-release-client.js';
import { DEFAULT_RELEASE_PROFILE } from './release-profile.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const JOB = 'a'.repeat(32);
const HEAD = 'b'.repeat(40);
const PROJECT = 'job-response-audit';
const loadModules = [
  'import base64, importlib.util, io, json, stat, struct, sys',
  'from contextlib import redirect_stdout',
  'from types import SimpleNamespace',
  'from unittest.mock import patch',
  'def load(name, path):',
  ' spec=importlib.util.spec_from_file_location(name,path)',
  ' module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module',
].join('\n');

function python(source, input) {
  // -B prevents import bytecode; all transport/identity seams below are in memory.
  const result = spawnSync('python3', ['-B', '-I', '-c', source], {
    cwd: root, encoding: 'utf8', timeout: 10000,
    input: input === undefined ? undefined : JSON.stringify(input),
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  return JSON.parse(result.stdout);
}

const fixtures = python(loadModules + '\n' + [
  'engine=load("job_response_engine","temporary-release.py")',
  'broker_module=load("job_response_broker","team-release-broker.py")',
  'base={"jobId":"a"*32,"environment":"dev","actor":"member","createdAt":1700000000,"updatedAt":1700000036,"finishedAt":1700000036,"errorDetails":[]}',
  'jobs={state:engine.Release.public_job({**base,"status":state,"stage":"building" if state=="failed" else "applying"}) for state in ("failed","uncertain")}',
  'broker=broker_module.Broker({"profile":{"stateRoot":"/unused-audit-state"},"allowedUsers":{"dev":["member"],"test":["member"]}})',
  'denials={}',
  'for action in ("status","reconcile"):',
  ' with patch.object(broker,"record",return_value={"actor":"another-member","environment":"dev"}):',
  '  try:broker.environment({"action":action,"body":{"jobId":"a"*32}},"member")',
  '  except broker_module.Refused as error:denials[action]={"error":str(error)}',
  '  else:raise AssertionError("Cross-actor access was accepted")',
  'print(json.dumps({"jobs":jobs,"denials":denials},ensure_ascii=False))',
].join('\n'));

function profile() {
  const value = structuredClone(DEFAULT_RELEASE_PROFILE);
  for (const key of Object.keys(value.baseImages)) value.baseImages[key] = 'reviewed/image@sha256:' + 'c'.repeat(64);
  return value;
}

function identity(p) {
  return { deploymentProjectId: PROJECT, deploymentProtocolVersion: 1, deploymentRepository: p.repository, deploymentBranch: p.branch };
}

function jobResponse(status = 'failed', action = 'status') {
  return {
    ...structuredClone(fixtures.jobs[status]),
    activity: { state: 'finished' },
    ...(action === 'reconcile' ? { observed: {}, readOnly: true, matchesRecordedImages: false, matchesRecordedCompose: false, matchesRecordedMcp: false } : {}),
  };
}

function connection({ response, exitCode = 1, timedOut = false, truncated = false, projectId } = {}) {
  const p = profile();
  const calls = [];
  const transport = createTemporaryReleaseTransport({
    port: 1, team: true, ...(projectId ? { projectId } : {}),
    bridge: async (path, { json } = {}) => {
      if (path === '/api/dsh-ssh/hosts') return { hosts: [{ ...p.target, user: 'member', auth: 'key', proxyJump: [] }] };
      assert.equal(path, '/api/dsh-ssh/exec');
      const encoded = json.command.match(/'([^']+)'$/)?.[1];
      assert.ok(encoded, 'Only the fixed encoded release entry is invoked');
      const request = JSON.parse(Buffer.from(encoded, 'base64').toString());
      calls.push(request);
      if (projectId && calls.length === 1) {
        assert.equal(request.action, 'overview');
        return { result: { exitCode: 0, stdout: JSON.stringify({ jobs: [], releaseId: null, ...identity(p) }) } };
      }
      return { result: { exitCode, timedOut, truncated, stdout: JSON.stringify(response), stderr: '' } };
    },
  });
  const client = createTemporaryReleaseClient({ profile: p, team: true, getUser: async () => ({ name: '成员' }), transport, ...(projectId ? { projectId } : {}) });
  return { client, transport, calls, profile: p };
}

async function requestJob(client, action, jobId = JOB) {
  return action === 'reconcile' ? client.reconcile({ jobId }) : client.status(jobId);
}

for (const action of ['status', 'reconcile']) {
  for (const status of ['failed', 'uncertain']) {
    for (const exitCode of [0, 1]) {
      test(`${action} reads real public_job ${status} through ${exitCode ? 'legacy exit 1' : 'exit 0'} without retry`, async () => {
        const response = jobResponse(status, action);
        assert.equal(response.head, undefined, 'Building failures need no completed image/head metadata');
        assert.equal(response.error, response.errorSummary);
        const f = connection({ response, exitCode });
        try {
          assert.deepEqual(await requestJob(f.client, action), response);
          assert.deepEqual(f.calls, [{ action, body: { jobId: JOB } }]);
        } finally { f.client.close(); }
      });
    }
  }
}

for (const action of ['status', 'reconcile']) {
  for (const status of ['failed', 'uncertain']) test(`${action} retains OA-only ${status} diagnostics`, async () => {
    const response = { ...jobResponse(status, action), deploymentMode: 'oa-only' };
    const f = connection({ response });
    try { assert.deepEqual(await requestJob(f.client, action), response); } finally { f.client.close(); }
  });
  for (const invalid of [{ deploymentMode: 'compose' }, { deploymentMode: 'oa-only', environment: 'test' }]) test(`${action} refuses invalid deployment mode ${JSON.stringify(invalid)}`, async () => {
    const f = connection({ response: { ...jobResponse('failed', action), ...invalid } });
    try { await assert.rejects(requestJob(f.client, action), /退出码/); } finally { f.client.close(); }
  });
}
test('OA-only migration refusal gives safe administrator guidance', async () => {
  const f = connection({ response: { error: 'OA-only migration required' } });
  try { await assert.rejects(f.client.restore({ environment: 'dev', jobId: JOB }), /管理员先完成 OA 独立发布迁移/); } finally { f.client.close(); }
});

test('latest-own status without a job id can read a legacy failed record', async () => {
  const f = connection({ response: jobResponse() });
  try {
    assert.equal((await f.client.status()).jobId, JOB);
    assert.deepEqual(f.calls, [{ action: 'status', body: {} }]);
  } finally { f.client.close(); }
});

test('OA-only build failure retains the submitted SHA and readable failure', async () => {
  const response = { ...jobResponse(), deploymentMode: 'oa-only', head: HEAD };
  const f = connection({ response, exitCode: 0 });
  try { assert.deepEqual(await f.client.status(JOB), response); }
  finally { f.client.close(); }
});

const malformed = [
  ['unknown deployment mode', value => ({ ...value, deploymentMode: 'unknown' })],
  ['OA-only test job', value => ({ ...value, deploymentMode: 'oa-only', environment: 'test' })],
  ['explicit protocol refusal', () => ({ error: 'Team release entry failed; query status before retrying start' })],
  ['explicit ok false', value => ({ ...value, ok: false })],
  ['mismatched job id', value => ({ ...value, jobId: 'd'.repeat(32) })],
  ['non-hex job id', value => ({ ...value, jobId: 'z'.repeat(32) })],
  ['invalid environment', value => ({ ...value, environment: 'prod' })],
  ['non-failure status', value => ({ ...value, status: 'delivered' })],
  ['unknown error code', value => ({ ...value, errorCode: 'UNKNOWN_FAILURE' })],
  ['different error alias', value => ({ ...value, error: 'A different error' })],
  ['empty summary', value => ({ ...value, error: '', errorSummary: '' })],
  ['oversized summary', value => ({ ...value, error: 'x'.repeat(4097), errorSummary: 'x'.repeat(4097) })],
  ['empty actor', value => ({ ...value, actor: '' })],
  ['oversized actor', value => ({ ...value, actor: 'x'.repeat(129) })],
  ['control character actor', value => ({ ...value, actor: 'member\nother' })],
  ['invalid created time', value => ({ ...value, createdAt: -1 })],
  ['fractional elapsed time', value => ({ ...value, elapsedSeconds: 1.5 })],
  ['updated time precedes creation', value => ({ ...value, updatedAt: value.createdAt - 1 })],
  ['missing updated time', value => { delete value.updatedAt; return value; }],
  ['accepted failure', value => ({ ...value, accepted: true })],
  ['empty stage', value => ({ ...value, stage: '' })],
  ['oversized stage', value => ({ ...value, stage: 'x'.repeat(81) })],
  ['invalid optional head', value => ({ ...value, head: 'short' })],
  ['unknown private field', value => ({ ...value, workerToken: 'PRIVATE_WORKER_TOKEN' })],
  ['invalid error details', value => ({ ...value, errorDetails: [42] })],
  ['invalid maintenance type', value => ({ ...value, maintenance: 'false' })],
];
for (const [name, change] of malformed) {
  for (const exitCode of [0, 1]) {
    test(`status refuses ${name} at exit ${exitCode} without retry`, async () => {
      const f = connection({ response: change(jobResponse()), exitCode });
      try {
        await assert.rejects(f.client.status(JOB), error => error.status === 503 && !/PRIVATE_WORKER_TOKEN/.test(error.message));
        assert.equal(f.calls.length, 1);
      } finally { f.client.close(); }
    });
  }
}

for (const action of ['status', 'reconcile']) {
  test(`${action} preserves the real broker cross-actor refusal`, async () => {
    assert.match(fixtures.denials[action].error, /Job belongs to another Unix user/);
    const f = connection({ response: fixtures.denials[action] });
    try {
      await assert.rejects(requestJob(f.client, action), { status: 503 });
      assert.equal(f.calls.length, 1);
    } finally { f.client.close(); }
  });
}

for (const [name, patch] of [
  ['missing read-only marker', { readOnly: undefined }],
  ['false read-only marker', { readOnly: false }],
  ['invalid image match', { matchesRecordedImages: 'false' }],
  ['invalid compose match', { matchesRecordedCompose: undefined }],
  ['invalid MCP match', { matchesRecordedMcp: 0 }],
]) {
  test(`reconcile refuses ${name}`, async () => {
    const f = connection({ response: { ...jobResponse('failed', 'reconcile'), ...patch } });
    try {
      await assert.rejects(f.client.reconcile({ jobId: JOB }), { status: 503 });
      assert.equal(f.calls.length, 1);
    } finally { f.client.close(); }
  });
}

for (const [name, metadata] of [
  ['timeout', { timedOut: true }], ['truncation', { truncated: true }],
  ['exit 2', { exitCode: 2 }], ['missing exit code', { exitCode: null }],
]) {
  test(`valid failed JSON never overrides ${name}`, async () => {
    const f = connection({ response: jobResponse(), ...metadata });
    try {
      await assert.rejects(f.client.status(JOB), { status: 503 });
      assert.equal(f.calls.length, 1);
    } finally { f.client.close(); }
  });
}

const nonReadBodies = {
  check: { head: HEAD }, promote: { releaseId: JOB }, restore: { environment: 'dev', jobId: JOB },
  start: { planId: JOB, confirmation: true, databaseRiskAccepted: true, mcpRestartAccepted: true },
  overview: {}, accept: { jobId: JOB, confirmation: true }, migration_report: { jobId: JOB },
  migration_retry: { jobId: JOB, confirmation: true, corrections: [] },
};
for (const [action, body] of Object.entries(nonReadBodies)) {
  test(`${action} cannot use the legacy failed-job exit override`, async () => {
    const f = connection({ response: jobResponse() });
    try {
      await assert.rejects(f.transport.request({ profile: f.profile, action, body }), { status: 503 });
      assert.deepEqual(f.calls, [{ action, body }]);
    } finally { f.client.close(); }
  });
}

test('the non-team transport does not acquire the legacy team exit override', async () => {
  const p = profile();
  let executions = 0;
  const transport = createTemporaryReleaseTransport({
    port: 1, team: false, script: 'pass',
    bridge: async path => {
      if (path === '/api/dsh-ssh/hosts') return { hosts: [{ ...p.target, auth: 'key', proxyJump: [] }] };
      assert.equal(path, '/api/dsh-ssh/exec');
      executions++;
      return { result: { exitCode: 1, stdout: JSON.stringify(jobResponse()), stderr: '' } };
    },
  });
  try {
    await assert.rejects(transport.request({ profile: p, action: 'status', body: { jobId: JOB } }), { status: 503 });
    assert.equal(executions, 1);
  } finally { transport.close(); }
});

test('generic project failure still requires the exact project identity', async () => {
  const p = profile();
  for (const change of [
    value => value,
    value => ({ ...value, deploymentProjectId: undefined }),
    value => ({ ...value, deploymentProjectId: 'other-project' }),
    value => ({ ...value, deploymentProtocolVersion: 2 }),
    value => ({ ...value, deploymentRepository: 'other/repository' }),
    value => ({ ...value, deploymentBranch: 'other-branch' }),
  ]) {
    const valid = { ...jobResponse(), ...identity(p) };
    const response = change(valid);
    const f = connection({ response, projectId: PROJECT });
    try {
      if (response === valid) assert.deepEqual(await f.client.status(JOB), response);
      else await assert.rejects(f.client.status(JOB), { status: 503 });
      assert.deepEqual(f.calls.map(call => call.action), ['overview', 'status']);
    } finally { f.client.close(); }
  }
});

test('real entry main separates failed job data from protocol errors with mocked sockets', () => {
  const cases = [];
  for (const action of ['status', 'reconcile']) {
    for (const state of ['failed', 'uncertain']) cases.push({ name: action + '-' + state, action, body: { jobId: JOB }, response: jobResponse(state, action), code: 0 });
  }
  cases.push(
    { name: 'error-only', action: 'status', body: { jobId: JOB }, response: fixtures.denials.status, code: 1 },
    { name: 'ok-false', action: 'status', body: { jobId: JOB }, response: { ...jobResponse(), ok: false }, code: 1 },
    { name: 'wrong-job', action: 'status', body: { jobId: 'd'.repeat(32) }, response: jobResponse(), code: 1 },
    { name: 'non-read-start', action: 'start', body: nonReadBodies.start, response: jobResponse(), code: 1 },
    { name: 'unknown-field', action: 'status', body: { jobId: JOB }, response: { ...jobResponse(), workerToken: 'PRIVATE_WORKER_TOKEN' }, code: 1 },
    { name: 'invalid-reconcile-marker', action: 'reconcile', body: { jobId: JOB }, response: { ...jobResponse('failed', 'reconcile'), readOnly: false }, code: 1 },
  );
  const results = python(loadModules + '\n' + [
    'entry=load("job_response_entry","team-release-entry.py")',
    'cases=json.load(sys.stdin);results=[]',
    'for case in cases:',
    ' data=json.dumps(case["response"],separators=(",",":")).encode();chunks=[data,b""]',
    ' class FakeSocket:',
    '  def __enter__(self):return self',
    '  def __exit__(self,*args):pass',
    '  def settimeout(self,*args):pass',
    '  def connect(self,*args):pass',
    '  def getsockopt(self,*args):return struct.pack("3i",123,0,0)',
    '  def sendall(self,data):assert json.loads(data)=={"action":case["action"],"body":case["body"]}',
    '  def shutdown(self,*args):pass',
    '  def recv(self,*args):return chunks.pop(0)',
    ' connection=FakeSocket();output=io.StringIO()',
    ' payload=base64.b64encode(json.dumps({"action":case["action"],"body":case["body"]}).encode()).decode()',
    ' with patch.object(entry,"installed_project_id",return_value=None),patch.object(entry.sys,"argv",["entry",payload]),patch.object(entry.os,"lstat",return_value=SimpleNamespace(st_mode=stat.S_IFSOCK|0o666,st_uid=0)),patch.object(entry.socket,"SO_PEERCRED",17,create=True),patch.object(entry.socket,"socket",return_value=connection),patch.object(entry.select,"select",return_value=([connection],[],[])),redirect_stdout(output):',
    '  code=entry.main()',
    ' results.append({"name":case["name"],"code":code,"response":json.loads(output.getvalue())})',
    'print(json.dumps(results,ensure_ascii=False))',
  ].join('\n'), cases);
  assert.equal(results.length, cases.length);
  for (let index = 0; index < cases.length; index++) {
    assert.equal(results[index].code, cases[index].code, cases[index].name);
    assert.deepEqual(results[index].response, cases[index].response, cases[index].name);
  }
});
