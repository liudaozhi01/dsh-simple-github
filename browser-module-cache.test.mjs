import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = name => readFile(new URL(name, import.meta.url), 'utf8');
const version = JSON.parse(await read('package.json')).version;

test('browser entry and every panel module dependency use the package version', async () => {
  const entry = await read('client.js');
  const panel = await read('panel.js');
  const roots = [...entry.matchAll(/import\('([^']+)'\)/g)].map(match => match[1]);
  assert.deepEqual(roots, [
    `/simple-github/panel.js?v=${version}`,
    `/simple-github/auto-install.js?v=${version}`,
  ]);
  const dependencies = [...panel.matchAll(/^import .+ from '([^']+)';/gm)].map(match => match[1]);
  assert.deepEqual(dependencies, [
    `./error-feedback.js?v=${version}`,
    `./schema-review-message.js?v=${version}`,
  ]);
  for (const path of dependencies) {
    const module = await import(new URL(path, import.meta.url));
    assert.ok(Object.keys(module).length > 0);
  }
});

test('new version links after an old unversioned dependency is already cached', async () => {
  const base = tmpdir();
  const directory = await mkdtemp(join(base, 'dsh-gh-esm-cache-'));
  try {
    await writeFile(join(directory, 'package.json'), '{"type":"module"}');
    const dependency = pathToFileURL(join(directory, 'error-feedback.js'));
    await writeFile(join(directory, 'error-feedback.js'), 'export function errorFeedback() {}\n');
    const stale = await import(dependency.href);
    assert.equal(stale.pushFailureMessage, undefined);

    await writeFile(join(directory, 'error-feedback.js'), await read('error-feedback.js'));
    await writeFile(join(directory, 'schema-review-message.js'), await read('schema-review-message.js'));
    const panel = await read('panel.js');
    await writeFile(join(directory, 'old-panel.js'), panel.replace(`./error-feedback.js?v=${version}`, './error-feedback.js'));
    await assert.rejects(import(pathToFileURL(join(directory, 'old-panel.js')).href), /does not provide an export named 'pushFailureMessage'/);

    await writeFile(join(directory, 'panel.js'), panel);
    const current = await import(pathToFileURL(join(directory, 'panel.js')).href + `?v=${version}`);
    assert.equal(typeof current.mount, 'function');
    const freshDependency = await import(dependency.href + `?v=${version}`);
    assert.equal(typeof freshDependency.pushFailureMessage, 'function');
    assert.equal((await import(dependency.href)).pushFailureMessage, undefined);
  } finally {
    assert.equal(dirname(directory), base);
    assert.ok(directory.startsWith(join(base, 'dsh-gh-esm-cache-')));
    await rm(directory, { recursive: true, force: false });
  }
});
