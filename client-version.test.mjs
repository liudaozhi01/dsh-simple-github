import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('client imports panel and installer with current package version to invalidate module cache',async()=>{
 const {version}=JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8'));
 const client=await readFile(new URL('./client.js',import.meta.url),'utf8');
 for(const asset of ['panel.js','auto-install.js'])assert.ok(client.includes(`/simple-github/${asset}?v=${version}`),`${asset} cache key must match package version`);
 assert.ok(!client.includes('?v=0.15.48'));
});
