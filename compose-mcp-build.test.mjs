import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
const fixture = String.raw`
import hashlib, importlib.util, json, pathlib, tempfile, unittest
s=importlib.util.spec_from_file_location('build','team-release-build.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
PIN='python:3.11-slim@sha256:'+'a'*64
HEAD='c'*40
SNAPSHOT={'formatVersion':1,'source':'compiled metadata','actions':{'read_account':{'method':'GET','path':'/accounts/{id}','bodySchema':{'type':'object','minimum':1}}}}
class Release:
 def __init__(self,root):
  self.stage=root/'stage';self.stage.mkdir();self.profile_id='one';self.project_id=None;self.broker=True;self.calls=[];self.rows={};self.volumes={}
  self.config={'docker':'fake-docker','baseImages':{k:PIN for k in ['node','mavenJava21','java','nginx']}}
 def run(self,args,timeout=120,extra=None):
  a=args[1:];self.calls.append((a,extra));
  if a[0]=='build':
   pathlib.Path(a[a.index('--iidfile')+1]).write_text('sha256:'+str(len([x for x,e in self.calls if x[0]=='build']))*64)
  if a[:2]==['volume','create']:
   k,v=a[a.index('--label')+1].split('=',1);self.volumes[a[-1]]={'Name':a[-1],'Driver':'local','Options':None,'Labels':{k:v}}
  if a[:2]==['volume','inspect']:return json.dumps([self.volumes[a[-1]]])
  if a[0]=='create':
   k,v=a[a.index('--label')+1].split('=',1);cid=format(len(self.rows)+1,'064x');self.rows[cid]={'Id':cid,'Config':{'Labels':{k:v}},'State':{'ExitCode':0,'OOMKilled':False}};return cid
  if a[0]=='inspect':return json.dumps([self.rows[a[-1]]])
  if a[0]=='wait':return '0'
  if a[0]=='cp':
   p=pathlib.Path(a[-1]);p.write_bytes(json.dumps(SNAPSHOT).encode() if a[1].endswith('mcp-backend-contract.json') else b'jar')
  return ''
 def inspect_images(self,images):self.images=images
class Tests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name);self.repo=self.root/'repo';self.repo.mkdir();self.release=Release(self.root)
  (self.repo/'backend').mkdir();(self.repo/'backend/pom.xml').write_text('<project/>')
  for n in ['package.json','package-lock.json']:(self.repo/n).write_text('{}')
  self.source=self.repo/'integrations/oa-personnel-mcp';self.source.mkdir(parents=True)
  for n in m.MCP_FILES:
   (self.source/n).write_bytes(json.dumps(SNAPSHOT).encode() if n.endswith('.json') else b'raise RuntimeError("candidate code MUST NOT execute on host")\n')
  for n in ['.env','config.json','secret.pem','notes.txt']:(self.source/n).write_text('must not enter MCP context')
 def tearDown(self):self.tmp.cleanup()
 def build(self,pin=PIN):return m.build(self.release,self.repo,HEAD,'d'*32,PIN,mcp_python_image=pin)
 def context(self):return next(self.release.stage.glob('build-*'))/'mcp'
 def test_oa_only_skips_payload_exporter_contract_and_mcp_image(self):
  self.release.oa_only=True
  (self.source/'backend_contract_snapshot.json').write_text('invalid snapshot')
  (self.source/'oa_mcp.py').write_text('invalid python!')
  tests=pathlib.Path('src/test/java/com/xinglian/oa');package=self.repo/'backend'/tests;package.mkdir(parents=True)
  for name in ['McpContractExportTest.java','OtherTest.java','service/McpContractExportTest.java']:
   path=package/name;path.parent.mkdir(exist_ok=True);path.write_text(name)
  self.assertEqual(set(self.build(None)),{'api','web'})
  work=self.context().parent
  self.assertTrue((package/'McpContractExportTest.java').is_file())
  self.assertFalse((work/'backend'/tests/'McpContractExportTest.java').exists())
  for name in ['OtherTest.java','service/McpContractExportTest.java']:
   self.assertEqual((work/'backend'/tests/name).read_text(),name)
  self.assertFalse((work/'web/integrations/oa-personnel-mcp').exists())
  self.assertFalse((work/'backend/team-mcp-transport.json').exists());self.assertFalse(self.context().exists())
  commands=[a for a,e in self.release.calls];self.assertFalse(any('mcp-backend-contract' in arg for a in commands for arg in a))
  command=next(a[-1] for a in commands if a[0]=='create')
  self.assertIn('-DskipTests package;',command);self.assertNotIn('mcp',command.lower())
  self.assertEqual(set(self.release.images),{'api','web'})
 def test_three_images_share_head_and_minimal_six_file_bundle(self):
  self.assertEqual(set(self.build()),{'api','web','mcp'})
  context=self.context();self.assertEqual({p.name for p in context.iterdir()},{*m.MCP_FILES.values(),'manifest.json','Dockerfile'})
  dockerfile=(context/'Dockerfile').read_text()
  self.assertIn('FROM '+PIN+'\n',dockerfile)
  self.assertIn('WORKDIR /app\n',dockerfile);self.assertIn('USER 10001:10001\n',dockerfile)
  self.assertIn('CMD ["python3","/app/remote_https.py"]',dockerfile)
  self.assertNotIn('RUN ',dockerfile);self.assertNotIn('COPY .',dockerfile)
  self.assertIn('COPY --chown=10001:10001 ',dockerfile)
  self.assertIn('LABEL org.opencontainers.image.revision="'+HEAD+'"',dockerfile)
  self.assertTrue(all('--pull=false' in a for a,e in self.release.calls if a[0]=='build'))
  self.assertTrue(all(e is None for a,e in self.release.calls))
 def test_normalized_manifest_binds_all_sources_targets_and_compiled_contract(self):
  self.build();context=self.context();raw=(context/'manifest.json').read_bytes();manifest=json.loads(raw)
  self.assertEqual(raw,m._encoded(manifest));self.assertEqual(manifest['head'],HEAD)
  self.assertEqual(manifest['backendContractSha256'],hashlib.sha256(m._encoded(SNAPSHOT)).hexdigest())
  self.assertEqual({(r['source'],r['target']) for r in manifest['files']},set(m.MCP_FILES.items()))
  for row in manifest['files']:
   self.assertEqual(row['sourceSha256'],hashlib.sha256((self.source/row['source']).read_bytes()).hexdigest())
   self.assertEqual(row['targetSha256'],hashlib.sha256((context/row['target']).read_bytes()).hexdigest())
  self.assertIn('io.xian.mcp.bundle-sha256="'+hashlib.sha256(raw).hexdigest()+'"',(context/'Dockerfile').read_text())
  self.assertFalse(manifest['gate']['authenticatedAcceptance']);self.assertFalse(manifest['gate']['fullReleaseGate'])
 def test_missing_or_unpinned_python_rejected_before_commands(self):
  for value in [None,'python:latest','python:3.11-slim','sha256:'+'a'*64,True]:
   with self.subTest(value=value),self.assertRaisesRegex(RuntimeError,'Python'):self.build(value)
  self.assertEqual(self.release.calls,[])
 def test_generic_namespace_does_not_require_python_or_mcp_sources(self):
  self.release.project_id='another-app'
  (self.source/'backend_contract_snapshot.json').unlink()
  self.assertEqual(set(self.build(None)),{'api','web'})
 def test_bad_python_syntax_rejected_without_running_docker(self):
  (self.source/'oa_mcp.py').write_text('def broken(:\n')
  with self.assertRaises(SyntaxError):self.build()
  self.assertEqual(self.release.calls,[])
 def test_missing_or_symlinked_member_rejected_before_commands(self):
  path=self.source/'system_actions.py';path.unlink()
  with self.assertRaises(FileNotFoundError):self.build()
  path.symlink_to(self.source/'oa_mcp.py')
  with self.assertRaisesRegex(RuntimeError,'Only regular'):self.build()
  self.assertEqual(self.release.calls,[])
 def test_no_import_or_execution_of_checkout_code(self):
  self.build()
  self.assertTrue(all((self.context()/n).read_bytes().startswith(b'raise RuntimeError') for n in m.MCP_FILES.values() if n.endswith('.py')))
unittest.main(argv=['fixture'])
`;
test('Compose MCP image bundle uses source-only parsing and immutable provenance (fake Docker)', () => {
  const result = spawnSync('python3', ['-I', '-c', fixture], { cwd: root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /Ran 8 tests/);
});
