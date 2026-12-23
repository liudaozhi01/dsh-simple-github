import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const source = fileURLToPath(new URL('./team-release-build.py', import.meta.url));
const fixture = String.raw`
import importlib.util,json,pathlib,tempfile,unittest,sys
s=importlib.util.spec_from_file_location('team_build',sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m)
PIN='example/image@sha256:'+'a'*64
SNAPSHOT={'formatVersion':1,'source':'compiled metadata','actions':{'read_account':{'method':'GET','path':'/accounts/{id}','bodySchema':{'type':'object','minimum':1}}}}
class Release:
 def __init__(self,root):
  self.stage=root/'stage'; self.stage.mkdir(); self.profile_id='profile-one'; self.calls=[]; self.containers={}; self.volumes={}; self.fail=None; self.broker=True; self.project_id=None
  self.config={'docker':'fake-docker','baseImages':{k:PIN for k in ['node','mavenJava21','java','nginx']}}
 def run(self,argv,timeout=120,extra=None):
  a=argv[1:];self.calls.append((a,extra,timeout))
  if a[0]=='build':
   if self.fail=='build':raise RuntimeError('build failed')
   pathlib.Path(a[a.index('--iidfile')+1]).write_text('sha256:'+'b'*64)
  if a[:2]==['volume','create']:
   label=a[a.index('--label')+1];k,v=label.split('=',1);self.volumes[a[-1]]={'Name':a[-1],'Driver':'local','Options':None,'Labels':{k:v}}
  if a[:2]==['volume','inspect']:
   v=self.volumes[a[-1]].copy()
   if self.fail=='volume':v['Options']={'type':'none','o':'bind','device':'/business'}
   return json.dumps([v])
  if a[0]=='create':
   cid=format(len(self.containers)+1,'064x');label=a[a.index('--label')+1];k,v=label.split('=',1)
   self.containers[cid]={'Id':cid,'Config':{'Labels':{k:v}},'State':{'ExitCode':0,'OOMKilled':False}}
   return cid+'\n'
  if a[0]=='inspect':
   value=self.containers[a[-1]].copy()
   if self.fail=='identity':value={**value,'Config':{'Labels':{}}}
   return json.dumps([value])
  if a[0]=='wait':return '1' if self.fail=='compile' else '0'
  if a[0]=='cp':
   target=pathlib.Path(a[-1])
   if ':/out/mcp-backend-contract.json' in a[1]:
    if self.fail=='missing':raise RuntimeError('Missing exported contract')
    if self.fail=='symlink':target.symlink_to(self.stage/'absent');return ''
    data=json.loads(json.dumps(SNAPSHOT))
    if self.fail=='drift':data['actions']['read_account']['bodySchema']['type']='array'
    if self.fail=='type-drift':data['actions']['read_account']['bodySchema']['minimum']=True
    if self.fail=='invalid':target.write_text('null')
    else:target.write_text(json.dumps(data))
   else:(target/'TEST-example.xml' if target.is_dir() else target).write_bytes(b'jar')
  return ''
 def inspect_images(self,images):assert set(images)==({'api','web','mcp'} if self.broker and self.project_id is None else {'api','web'})
class Tests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name);self.r=Release(self.root);self.repo=self.root/'repo';self.repo.mkdir()
  (self.repo/'backend').mkdir();(self.repo/'backend/pom.xml').write_text('<project/>')
  for f in ['package.json','package-lock.json']:(self.repo/f).write_text('{}')
  self.snapshot=self.repo/'integrations/oa-personnel-mcp/backend_contract_snapshot.json';self.snapshot.parent.mkdir(parents=True);self.snapshot.write_text(json.dumps(SNAPSHOT))
  for name in ['remote_mcp.py','oa_mcp.py','system_actions.py','backend_contract_runtime.py']:(self.snapshot.parent/name).write_text('VALUE = 1\n')
 def tearDown(self):self.tmp.cleanup()
 def build(self,run_tests=False):return m.build(self.r,self.repo,'c'*40,'d'*32,PIN,run_tests,mcp_python_image=PIN)
 def creates(self):return [(a,e) for a,e,t in self.r.calls if a[0]=='create']
 def test_default_legacy_exports_compiled_contract_without_business_database(self):
  self.assertEqual(set(self.build()),{'api','web','mcp'})
  self.assertEqual(len(self.creates()),1);runner,env=self.creates()[0];self.assertIsNone(env)
  package,gate,artifact=runner[-1].split('; ',2)
  self.assertIn('-DskipTests package',package);self.assertIn('-Dtest=McpContractExportTest test',gate)
  self.assertNotIn('skipTests',gate);self.assertNotIn('maven.test.skip',gate)
  self.assertIn('-Dmcp.transport=/work/team-mcp-transport.json',gate);self.assertIn('-Dmcp.contract.output=/out/mcp-backend-contract.json',gate)
  self.assertIn('test -s /out/mcp-backend-contract.json',artifact)
  output=self.r.stage/'mcp-backend-contract.json';self.assertEqual(json.loads(output.read_text()),SNAPSHOT);self.assertEqual(output.stat().st_mode&0o777,0o600)
  work=next(p for p in self.r.stage.iterdir() if p.is_dir())
  self.assertEqual(json.loads((work/'backend/team-mcp-transport.json').read_text()),{'actions':{'read_account':{'method':'GET','path':'/accounts/{id}'}}})
  self.assertFalse(any('MYSQL' in ' '.join(a) for a,e,t in self.r.calls));self.assertFalse(any(a[0]=='exec' for a,e,t in self.r.calls))
  for flag in ['--cpus','--memory','--memory-swap','--pids-limit','--cap-drop','--security-opt']:self.assertIn(flag,runner)
  self.assertIn('10001:10001',runner);self.assertNotIn('type=bind',' '.join(runner));self.assertNotIn('docker.sock',' '.join(runner));self.assertNotIn('--privileged',runner)
  self.assertEqual([a[-1] for a,e,t in self.r.calls if a[0]=='rm'],[format(1,'064x')]);self.assertFalse(any('prune' in a for a,e,t in self.r.calls))
 def test_frontend_shared_labels_exact_copy_only_reviewed_files(self):
  resources=self.repo/'backend/src/main/resources';resources.mkdir(parents=True)
  expected=b'{"modules":{"oa":"OA"},"actions":{"submit":"submit"}}\n'
  (resources/'operation-log-labels.json').write_bytes(expected)
  (resources/'oa-regions.json').write_bytes(b'[]\n')
  (resources/'new-shared.json').write_text('{"private":"not-for-web"}')
  (resources/'application.yml').write_text('private: true')
  source=self.repo/'backend/src/main/java/Example.java';source.parent.mkdir(parents=True);source.write_text('class Example {}')
  self.build();work=next(p for p in self.r.stage.iterdir() if p.is_dir());front=work/'web/backend'
  self.assertEqual((front/'src/main/resources/operation-log-labels.json').read_bytes(),expected)
  self.assertEqual((front/'src/main/resources/oa-regions.json').read_bytes(),b'[]\n')
  self.assertEqual(sorted(p.name for p in (front/'src/main/resources').iterdir()),['oa-regions.json','operation-log-labels.json'])
  for name in ['src/main/resources/new-shared.json','src/main/resources/application.yml','pom.xml','src/main/java/Example.java']:self.assertFalse((front/name).exists(),name)
 def test_other_namespace_does_not_require_snapshot_or_export(self):
  self.r.project_id='another-project';self.snapshot.unlink();self.build()
  self.assertNotIn('McpContractExportTest',self.creates()[0][0][-1]);self.assertFalse((self.r.stage/'mcp-backend-contract.json').exists())
 def test_non_broker_does_not_enable_gate(self):
  self.r.broker=False;self.snapshot.unlink();self.build();self.assertNotIn('McpContractExportTest',self.creates()[0][0][-1])
 def test_opt_in_tests_keep_isolated_database_and_do_not_skip(self):
  self.build(True);self.assertEqual(len(self.creates()),2);db,de=self.creates()[0];runner,re=self.creates()[1]
  self.assertEqual(de['MYSQL_ROOT_PASSWORD'],re['MYSQL_TEST_PASSWORD']);self.assertNotIn('skipTests',runner[-1]);self.assertIn('McpContractExportTest',runner[-1])
  package=runner[-1].split('; ',1)[0];self.assertIn('-Dmcp.transport=/work/team-mcp-transport.json',package);self.assertNotIn('-Dtest=',package)
  self.assertEqual(re['MYSQL_TEST_URL'],'jdbc:mysql://127.0.0.1:3306');self.assertIn('container:'+format(1,'064x'),runner)
  for args,env in self.creates():self.assertNotIn(de['MYSQL_ROOT_PASSWORD'],' '.join(args))
  self.assertEqual([a[-1] for a,e,t in self.r.calls if a[0]=='rm'],[format(2,'064x'),format(1,'064x')])
 def test_missing_export_stops_before_runtime_images(self):
  self.r.fail='missing'
  with self.assertRaisesRegex(RuntimeError,'Missing exported contract'):self.build()
  self.assertEqual(len([a for a,e,t in self.r.calls if a[0]=='build']),1);self.assertTrue(any(a[0]=='rm' for a,e,t in self.r.calls))
 def test_boolean_numeric_contract_drift_is_not_equal(self):
  self.r.fail='type-drift'
  with self.assertRaisesRegex(RuntimeError,'differs from reviewed snapshot'):self.build()
  self.assertEqual(len([a for a,e,t in self.r.calls if a[0]=='build']),1)
 def test_full_snapshot_drift_stops_before_runtime_images(self):
  self.r.fail='drift'
  with self.assertRaisesRegex(RuntimeError,'differs from reviewed snapshot'):self.build()
  self.assertEqual(len([a for a,e,t in self.r.calls if a[0]=='build']),1);self.assertTrue(any(a[0]=='rm' for a,e,t in self.r.calls))
 def test_compile_failure_does_not_copy_output(self):
  self.r.fail='compile'
  with self.assertRaisesRegex(RuntimeError,'Maven build/tests failed'):self.build()
  self.assertFalse(any(a[0]=='cp' for a,e,t in self.r.calls));self.assertEqual(len(self.creates()),1)
 def test_invalid_and_symlink_export_rejected(self):
  for failure in ['invalid','symlink']:
   with self.subTest(failure=failure):
    self.r.fail=failure
    with self.assertRaises((RuntimeError,FileNotFoundError)):self.build()
    target=self.r.stage/'mcp-backend-contract.json'
    if target.exists() or target.is_symlink():target.unlink()
 def test_preexisting_contract_cannot_be_reused(self):
  (self.r.stage/'mcp-backend-contract.json').write_text(json.dumps(SNAPSHOT))
  with self.assertRaisesRegex(RuntimeError,'already exists'):self.build()
 def test_duplicate_snapshot_fields_rejected_before_docker(self):
  self.snapshot.write_text('{"formatVersion":1,"actions":{},"actions":{}}')
  with self.assertRaisesRegex(RuntimeError,'Duplicate MCP contract field'):self.build()
  self.assertEqual(self.r.calls,[])
 def test_missing_snapshot_rejected_before_docker(self):
  self.snapshot.unlink()
  with self.assertRaises(FileNotFoundError):self.build()
  self.assertEqual(self.r.calls,[])
 def test_invalid_transport_rejected_without_running_source(self):
  data=json.loads(json.dumps(SNAPSHOT));data['actions']['read_account']['method']='GET; bad';self.snapshot.write_text(json.dumps(data))
  with self.assertRaisesRegex(RuntimeError,'Invalid MCP transport'):self.build()
  self.assertEqual(self.r.calls,[])
 def test_source_symlinks_rejected_before_docker(self):
  (self.repo/'backend/link').symlink_to(self.snapshot)
  with self.assertRaisesRegex(RuntimeError,'Only regular'):self.build()
  self.assertEqual(self.r.calls,[])
 def test_cache_host_bind_rejected(self):
  self.r.fail='volume'
  with self.assertRaisesRegex(RuntimeError,'cache identity mismatch'):self.build()
  self.assertEqual(self.creates(),[])
 def test_ownership_mismatch_never_destroys_container(self):
  self.r.fail='identity'
  with self.assertRaisesRegex(RuntimeError,'cleanup incomplete'):self.build()
  self.assertFalse(any(a[0]=='rm' for a,e,t in self.r.calls))
unittest.main(argv=['fixture'])
`;
test('legacy MCP compiled gate: isolated Docker, immutable snapshot, namespace and cleanup', () => {
  const result = spawnSync('python3', ['-I', '-c', fixture, source], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /Ran 17 tests/);
});
