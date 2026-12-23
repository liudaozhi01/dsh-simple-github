import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
const fixture = String.raw`
import importlib.util,json,pathlib,tempfile,unittest,os,stat
from unittest.mock import patch
from types import SimpleNamespace

def load(name,filename):
 spec=importlib.util.spec_from_file_location(name,filename);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
b=load('broker','team-release-broker.py');e=load('entry','team-release-entry.py')
class Tests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name)
  self.engine=self.root/'engine.py';self.engine.write_text('# trusted engine')
  self.build=self.root/'build.py';self.build.write_text('# trusted build')
  for name in ['xian-oa-test-database.py','xian-oa-test-schema-plan.py']:(self.root/name).write_text('# trusted '+name)
  self.config={'profile':{'stateRoot':str(self.root/'state')},'allowedUsers':{'dev':['alice'],'test':['reviewer']},'mysqlImage':'mysql@sha256:'+'1'*64};self.broker=b.Broker(self.config)
 def tearDown(self):self.tmp.cleanup()
 def dispatch(self,check,project=None,private=None):
  real=pathlib.Path
  def path(value):return self.root if value=='/var/tmp' else real(value)
  with patch.object(b,'Path',side_effect=path),patch.object(b,'ENGINE',self.engine),patch.object(b,'BUILD',self.build),patch.object(b,'PROJECT_ID',project),patch.object(b,'private',side_effect=private),patch.object(b.pwd,'getpwuid',return_value=SimpleNamespace(pw_name='alice')),patch.object(b,'execute',side_effect=check):
   return self.broker.dispatch({'action':'check','body':{'head':'a'*40}},1001)
 def test_oa_only_copies_trusted_database_helpers_without_mcp(self):
  observed=[]
  def execute(stage,*args):
   self.assertEqual({p.name for p in stage.iterdir()},{'script.py','build.py','database.py','schema-plan.py'})
   for name in ['script.py','build.py','database.py','schema-plan.py']:
    metadata=(stage/name).lstat();self.assertTrue(stat.S_ISREG(metadata.st_mode));self.assertEqual(stat.S_IMODE(metadata.st_mode),0o600)
   return {'ok':True}
  self.assertEqual(self.dispatch(execute,private=lambda p,*_:observed.append(p)),{'ok':True})
  self.assertNotIn(self.root/'xian-oa-mcp-compose.py',observed)
  self.assertFalse(any(p.name.startswith('dsh-release-') for p in self.root.iterdir()))
 def test_other_namespace_does_not_copy_or_validate_oa_helpers(self):
  observed=[]
  def execute(stage,*args):
   self.assertEqual(set(p.name for p in stage.iterdir()),{'script.py','build.py'});return {'ok':True}
  self.dispatch(execute,project='other-app',private=lambda p,*_:observed.append(p))
  self.assertFalse(any(p.name=='xian-oa-mcp-compose.py' for p in observed))
 def test_untrusted_installed_database_helper_stops_dispatch(self):
  calls=[]
  def private(path,*args):
   if path.name=='xian-oa-test-database.py':raise b.Refused('Unsafe root-owned path')
  with self.assertRaisesRegex(b.Refused,'Unsafe root-owned path'):self.dispatch(lambda *args:calls.append(args),private=private)
  self.assertEqual(calls,[]);self.assertFalse(any(p.name.startswith('dsh-release-') for p in self.root.iterdir()))
 def test_old_config_does_not_activate_mcp_image_or_helper(self):
  self.config['mcpPythonImage']='python@sha256:'+'a'*64
  def execute(stage,profile,action,body,user,uid,mysql):
   self.assertFalse((stage/'mcp-compose.py').exists());self.assertEqual(mysql,self.config['mysqlImage'])
   return {'ok':True}
  self.assertEqual(self.dispatch(execute),{'ok':True})
 def test_start_schema_forwards_explicit_mcp_consent_in_both_hops(self):
  request={'action':'start','body':{'planId':'a'*32,'confirmation':True,'databaseRiskAccepted':True,'mcpRestartAccepted':True}}
  wire=json.dumps(request).encode();self.assertEqual(b.request_object(wire),request);self.assertEqual(e.validate_request(wire),request)
  # It is optional at transport level: engine alone resolves trusted plan/environment.
  del request['body']['mcpRestartAccepted'];wire=json.dumps(request).encode();self.assertEqual(b.request_object(wire),request);self.assertEqual(e.validate_request(wire),request)
 def test_mcp_consent_cannot_be_smuggled_into_other_action(self):
  for action,body in [('check',{'head':'a'*40}),('accept',{'jobId':'b'*32,'confirmation':True}),('status',{})]:
   body['mcpRestartAccepted']=True;wire=json.dumps({'action':action,'body':body}).encode()
   with self.assertRaises(b.Refused):b.request_object(wire)
   with self.assertRaises(ValueError):e.validate_request(wire)
 def test_transport_still_rejects_identity_profile_and_duplicate_fields(self):
  for request in [{'action':'start','body':{'planId':'a'*32,'confirmation':True,'databaseRiskAccepted':True,'profile':{}}},{'action':'check','body':{'head':'a'*40},'actor':'alice'}]:
   wire=json.dumps(request).encode()
   with self.assertRaises(b.Refused):b.request_object(wire)
   with self.assertRaises(ValueError):e.validate_request(wire)
  wire=b'{"action":"check","action":"start","body":{}}'
  with self.assertRaises(b.Refused):b.request_object(wire)
  with self.assertRaises(ValueError):e.validate_request(wire)
 def test_authorization_still_uses_trusted_plan_actor_environment(self):
  request={'action':'start','body':{'planId':'a'*32,'mcpRestartAccepted':True}}
  for record in [{'actor':'alice','environment':'test'},{'actor':'other','environment':'dev'}]:
   with patch.object(self.broker,'record',return_value=record),self.assertRaises(b.Refused):self.broker.environment(request,'alice')
 def test_mcp_helper_is_not_selected_by_uploaded_path(self):
  wire=json.dumps({'action':'start','body':{'planId':'a'*32,'confirmation':True,'databaseRiskAccepted':True,'mcpHelper':'/tmp/evil.py'}}).encode()
  with self.assertRaises(b.Refused):b.request_object(wire)
  with self.assertRaises(ValueError):e.validate_request(wire)
 def test_root_path_checker_rejects_symlink_and_writable_parent(self):
  helper=self.root/'xian-oa-mcp-compose.py'
  original=pathlib.Path.lstat
  def meta(path):
   if path==helper:return SimpleNamespace(st_uid=0,st_mode=stat.S_IFLNK|0o600)
   return SimpleNamespace(st_uid=0,st_mode=stat.S_IFDIR|0o755)
  with patch.object(pathlib.Path,'lstat',meta),self.assertRaisesRegex(b.Refused,'Unsafe root-owned path'):b.private(helper)
  def writable(path):return SimpleNamespace(st_uid=0,st_mode=(stat.S_IFREG|0o600) if path==helper else (stat.S_IFDIR|0o777))
  with patch.object(pathlib.Path,'lstat',writable),self.assertRaisesRegex(b.Refused,'Unsafe root-owned path'):b.private(helper)
unittest.main(argv=['fixture'])
`;
test('MCP broker trust boundary and entry consent transport: isolated, no root or remote', () => {
  const result = spawnSync('python3', ['-I', '-c', fixture], { cwd: root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /Ran 10 tests/);
});
