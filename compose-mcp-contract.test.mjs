import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
const fixture = String.raw`
import copy, importlib.util, json, unittest
s=importlib.util.spec_from_file_location('mcp_compose','mcp-compose.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
ID='sha256:'+'a'*64
HEAD='b'*40
SHA='c'*64
PIN='python:3.11-slim@sha256:'+'d'*64
class Tests(unittest.TestCase):
 def test_fixed_policy_and_bootstrap_pin(self):
  policy=m.canonical_mcp_service(ID)
  m.validate_mcp_service(policy,ID)
  m.validate_mcp_service({'services':{'mcp':policy}},ID)
  m.validate_mcp_service(m.canonical_mcp_service(PIN),PIN)
  self.assertEqual(policy['user'],'10001:10001')
  self.assertEqual(policy['command'],['python3','/app/remote_https.py'])
  self.assertEqual(policy['ports'],[{'host_ip':'127.0.0.1','published':'18767','target':18767,'protocol':'tcp'}])
  self.assertEqual(policy['networks'],{'internal':None})
  self.assertEqual(policy['environment']['MCP_OA_URL'],'http://api:8081')
  self.assertEqual(policy['environment']['MCP_BIND_HOST'],'0.0.0.0')
  self.assertIn('"Host":"xian-dev.thoughtvision.com.cn"',m.HEALTH_CODE)
  self.assertIn('/oa-mcp/login',m.HEALTH_CODE)
  self.assertIn('timeout=3',m.HEALTH_CODE)
  compile(m.HEALTH_CODE,'healthcheck','exec')
 def test_unpinned_or_malformed_images_rejected(self):
  for image in ['python:latest','python:3.11','sha256:'+'a'*63,'x@sha256:'+'A'*64,None,True,'x@sha256:'+'a'*64+';x']:
   with self.subTest(image=image),self.assertRaises(RuntimeError):m.canonical_mcp_service(image)
 def test_known_compose_normalization(self):
  policy=m.canonical_mcp_service(ID)
  policy.update({'cpus':'0.5','mem_limit':268435456,'security_opt':['no-new-privileges=true'],'networks':{'internal':{}},'working_dir':'/app','entrypoint':[]})
  policy['ports'][0].update({'published':18767,'mode':'ingress'})
  for k,v in [('interval',10),('timeout',5),('start_period',10)]:policy['healthcheck'][k]=v*1000000000
  m.validate_mcp_service(policy,ID)
  policy['networks']=['internal'];m.validate_mcp_service(policy,ID)
  policy['entrypoint']=None;policy['mem_limit']='268435456';m.validate_mcp_service(policy,ID)
 def test_extra_capabilities_fail_closed(self):
  bad={'privileged':True,'volumes':['/:/host'],'env_file':['/etc/private'],'secrets':['secret'],'extra_hosts':['api:127.0.0.1'],'network_mode':'host','pid':'host','ipc':'host','devices':['/dev/sda'],'cap_add':['SYS_ADMIN'],'entrypoint':['sh'],'userns_mode':'host','build':'.','configs':['secret'],'container_name':'controlled-name','ports_extra':[1]}
  for key,value in bad.items():
   with self.subTest(key=key),self.assertRaises(RuntimeError):
    policy=m.canonical_mcp_service(ID);policy[key]=value;m.validate_mcp_service(policy,ID)
 def test_fixed_fields_cannot_change(self):
  bad={'image':'sha256:'+'e'*64,'command':['sh','-c','python3 /app/remote_https.py'],'user':'0','read_only':False,'cap_drop':[],'security_opt':[],'tmpfs':['/tmp:exec,size=2g'],'pids_limit':True,'cpus':True,'mem_limit':'1g','restart':'always','networks':{'other':None},'working_dir':'/tmp','environment':{'MCP_BIND_HOST':'127.0.0.1'},'healthcheck':{'disable':True}}
  for key,value in bad.items():
   with self.subTest(key=key),self.assertRaises(RuntimeError):
    policy=m.canonical_mcp_service(ID);policy[key]=value;m.validate_mcp_service(policy,ID)
  for network in [{'default':None},['default'],{'internal':None,'default':None}]:
   with self.subTest(network=network),self.assertRaises(RuntimeError):
    policy=m.canonical_mcp_service(ID);policy['networks']=network;m.validate_mcp_service(policy,ID)
  with self.assertRaises(RuntimeError):
   policy=m.canonical_mcp_service(ID);policy['environment']['MCP_OA_URL']='http://api:8080';m.validate_mcp_service(policy,ID)
  for key,value in [('host_ip','0.0.0.0'),('published','18768'),('target',8080),('protocol','udp')]:
   with self.subTest(port=key),self.assertRaises(RuntimeError):
    policy=m.canonical_mcp_service(ID);policy['ports'][0][key]=value;m.validate_mcp_service(policy,ID)
 def test_artifact_metadata_rechecks_immutable_id_and_labels(self):
  class Release:
   config={'docker':'fake-docker'}
   def run(self,args):
    self.args=args
    return json.dumps([{'Id':ID,'Config':{'Labels':{'org.opencontainers.image.revision':HEAD,'io.xian.mcp.bundle-sha256':SHA}}}])
  release=Release()
  self.assertEqual(m.artifact_metadata(release,ID,HEAD),{'head':HEAD,'imageId':ID,'bundleSha256':SHA})
  self.assertEqual(release.args,['fake-docker','image','inspect',ID])
  for rows in [[],[{'Id':'sha256:'+'f'*64}],[{'Id':ID,'Config':{'Labels':{'org.opencontainers.image.revision':'d'*40,'io.xian.mcp.bundle-sha256':SHA}}}],[{'Id':ID,'Config':{'Labels':{'org.opencontainers.image.revision':HEAD}}}]]:
   release.run=lambda args:json.dumps(rows)
   with self.subTest(rows=rows),self.assertRaises(RuntimeError):m.artifact_metadata(release,ID,HEAD)
  with self.assertRaises(RuntimeError):m.artifact_metadata(release,PIN,HEAD)
unittest.main(argv=['fixture'])
`;
test('Compose MCP fixed policy and image provenance (no Docker)', () => {
  const result = spawnSync('python3', ['-I', '-c', fixture], { cwd: root, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /Ran 6 tests/);
});
