import test from 'node:test';
import assert from 'node:assert/strict';
import { createGithubIdentityTool } from './identity-tool.js';
import { createService } from './core.js';

test('native identity projects only the status service name and availability', async () => {
  const calls = [];
  const tool = createGithubIdentityTool({ async route(...args) {
    calls.push(args);
    return { ok: true, ghAvailable: true, csrfToken: 'private-csrf', project: { repository: 'private/project' }, user: { name: '当前姓名', login: 'private-login', email: 'private@example.invalid', token: 'private-token' } };
  } });
  const value = await tool.execute({});
  assert.deepEqual(calls, [['status']]);
  assert.deepEqual(value, { ok: true, ghAvailable: true, user: { name: '当前姓名' } });
  assert.deepEqual(JSON.parse(tool.output.render({}, value)[0].text), value);
  assert.doesNotMatch(JSON.stringify(value), /private-|csrf|login|email|token|project/);
  assert.equal(tool.name, 'simple_github_identity');
  assert.equal(tool.host, 'independent');
  assert.equal(tool.parameters.additionalProperties, false);
  assert.equal(tool.output.schema.additionalProperties, false);
  assert.equal(tool.output.schema.properties.user.oneOf[1].additionalProperties, false);
});

test('native identity does not accept caller identities or commands', async () => {
  let calls = 0;
  const tool = createGithubIdentityTool({ async route() { calls++; } });
  for (const args of [undefined, null, [], 'identity', { name: '另一姓名' }, { route: 'login' }, { login: 'administrator' }]) {
    await assert.rejects(tool.execute(args), /不接受参数/);
  }
  assert.equal(calls, 0);
});

test('native identity preserves unavailable, signed-out and empty-name states', async () => {
  for (const [status, expected] of [
    [{ ok: true, ghAvailable: false, user: null }, { ok: true, ghAvailable: false, user: null }],
    [{ ok: true, ghAvailable: true, user: null }, { ok: true, ghAvailable: true, user: null }],
    [{ ok: true, ghAvailable: true, user: { name: '', login: 'not-a-display-name' } }, { ok: true, ghAvailable: true, user: { name: '' } }],
    [{ ok: false, ghAvailable: false, user: null }, { ok: false, ghAvailable: false, user: null }],
  ]) {
    const tool = createGithubIdentityTool({ async route() { return status; } });
    assert.deepEqual(await tool.execute({}), expected);
  }
});

test('native identity errors do not publish upstream diagnostics', async () => {
  const tool = createGithubIdentityTool({ async route() { throw new Error('private-token private-csrf private-account'); } });
  await assert.rejects(tool.execute({}), error => {
    assert.equal(error.message, '暂时无法读取 GitHub 协作登录身份。');
    assert.doesNotMatch(String(error.stack), /private-/);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('native identity reuses canonical gh status without logging in or writing', async () => {
  const calls = [];
  const service = createService({ ghPath: 'fixture-gh', command: async (command, args, options) => {
    calls.push({ command, args });
    assert.equal(options.env.GH_PROMPT_DISABLED, '1');
    assert.equal(options.env.GH_TOKEN, undefined);
    return { stdout: JSON.stringify({ name: '接口姓名', login: 'account-name', avatar_url: 'https://avatars.githubusercontent.com/u/1' }) };
  } });
  try {
    const tool = createGithubIdentityTool(service);
    assert.deepEqual(await tool.execute({}), { ok: true, ghAvailable: true, user: { name: '接口姓名' } });
    assert.deepEqual(calls, [{ command: 'fixture-gh', args: ['api', 'user', '--hostname', 'github.com'] }]);
  } finally { service.close(); }
});
