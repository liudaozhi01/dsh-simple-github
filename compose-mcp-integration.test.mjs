import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('.', import.meta.url));
// Only Docker's process boundary is replaced. Production Compose parsing,
// runtime observation, image provenance, history, and reconciliation run intact.
const fixture = String.raw`
import contextlib,copy,importlib.util,json,pathlib,sys,tempfile,unittest
from unittest.mock import patch
ROOT=pathlib.Path(sys.argv[1])
def load(name,path):
 s=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m
engine=load('compose_engine',ROOT/'temporary-release.py')
policy=load('compose_policy',ROOT/'mcp-compose.py')
broker=load('compose_broker',ROOT/'team-release-broker.py')
HEAD='a'*40
PIN='python@sha256:'+'b'*64
IMAGES={'api':'sha256:'+'1'*64,'web':'sha256:'+'2'*64,'mcp':'sha256:'+'3'*64}
DB='sha256:'+'4'*64
BUNDLE='5'*64
# Normalization forms captured from a local Compose 5.1 run, then adapted to
# the verified server contract: internal network and api:8081. This is not a
# capture of the server itself; the integrator separately verifies that config.
ADAPTED_COMPOSE_NORMALIZATION=json.loads(r'''{
 "name":"oa-mcp-policy-check",
 "networks":{"internal":{"name":"oa-mcp-policy-check_internal","ipam":{}}},
 "services":{"mcp":{
  "cap_drop":["ALL"],"cpus":0.5,"command":["python3","/app/remote_https.py"],"entrypoint":null,
  "environment":{"MCP_BIND_HOST":"0.0.0.0","MCP_OA_URL":"http://api:8081","MCP_PORT":"18767","MCP_PUBLIC_HOST":"xian-dev.thoughtvision.com.cn","PYTHONDONTWRITEBYTECODE":"1"},
  "healthcheck":{"test":["CMD","python3","-c","import urllib.request; r=urllib.request.Request(\"http://127.0.0.1:18767/oa-mcp/login\",headers={\"Host\":\"xian-dev.thoughtvision.com.cn\"}); o=urllib.request.build_opener(urllib.request.ProxyHandler({})); s=o.open(r,timeout=3); assert s.status==200; s.close()"],"timeout":"5s","interval":"10s","retries":3,"start_period":"10s"},
  "image":"public.ecr.aws/docker/library/python@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7",
  "mem_limit":"268435456","networks":{"internal":null},"pids_limit":128,
  "ports":[{"mode":"ingress","host_ip":"127.0.0.1","target":18767,"published":"18767","protocol":"tcp"}],
  "read_only":true,"restart":"unless-stopped","security_opt":["no-new-privileges:true"],"tmpfs":["/tmp:nosuid,nodev,noexec,size=16m"],"user":"10001:10001"
 }}
}''')

class Release(engine.Release):
 def __init__(self,root):
  self.state=root/'state';self.state.mkdir();self.stage=root/'stage';self.stage.mkdir()
  self.entry=self.stage/'script.py';self.entry.write_text('# isolated')
  self.roots={e:root/e for e in ('dev','test')};self.projects={e:'oa-'+e for e in self.roots}
  for p in self.roots.values():
   p.mkdir();(p/'compose.yaml').write_text('# fixture');(p/'nginx.conf').write_text('# fixture')
  self.broker=True;self.project_id=None;self._mcp_compose=policy;self.calls=[]
  self.config={'docker':'fixture-docker'};self.profile={'repository':'ssal-team/xian-oa','branch':'dev'}
  self.user='operator';self.env={'DSH_RELEASE_MCP_IMAGE':PIN};self.keep_stage=False
  self.configs={e:self.make_config(e) for e in self.roots}
  self.rows={};self.present=True
  for e in self.roots:
   for service in (*self.app_services(e),'db'):
    self.rows[(e,service)]=self.make_row(e,service)
 def database_enabled(self):return False
 @contextlib.contextmanager
 def lock(self,*args,**kwargs):yield
 def make_config(self,e):
  services={'api':{'image':IMAGES['api']},'web':{'image':IMAGES['web'],'volumes':[{'type':'bind','source':str(self.roots[e]/'nginx.conf'),'target':'/etc/nginx/conf.d/default.conf','read_only':True}]},'db':{'image':DB}}
  if e=='dev':services['mcp']=policy.canonical_mcp_service(IMAGES['mcp'])
  return {'services':services,'networks':{'internal':{'name':self.projects[e]+'_internal'}}}
 def make_row(self,e,service):
  image=DB if service=='db' else IMAGES[service]
  cid=format((10 if e=='dev' else 20)+('api','web','mcp','db').index(service),'064x')
  row={'Id':cid,'Image':image,'Config':{'Image':image,'Labels':{'com.docker.compose.project':self.projects[e],'com.docker.compose.service':service}},'State':{'Running':True,'Health':{'Status':'healthy'},'StartedAt':'2026-12-23T00:00:00Z'},'RestartCount':0}
  if service=='mcp':
   spec=policy.canonical_mcp_service(image)
   row['Config']['Labels'].update({'org.opencontainers.image.revision':HEAD,'io.xian.mcp.bundle-sha256':BUNDLE})
   row['Config'].update(User=spec['user'],Cmd=spec['command'],Entrypoint=None,WorkingDir='/app',Env=['PATH=/usr/bin']+[k+'='+v for k,v in spec['environment'].items()],Healthcheck={'Test':spec['healthcheck']['test'],'Interval':10000000000,'Timeout':5000000000,'StartPeriod':10000000000,'Retries':3})
   row['HostConfig']={'ReadonlyRootfs':True,'Privileged':False,'CapDrop':['ALL'],'CapAdd':None,'SecurityOpt':['no-new-privileges'],'Tmpfs':{'/tmp':'nosuid,nodev,noexec,size=16m'},'PidsLimit':128,'NanoCpus':500000000,'Memory':268435456,'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0},'NetworkMode':self.projects[e]+'_internal','PortBindings':{'18767/tcp':[{'HostIp':'127.0.0.1','HostPort':'18767'}]}}
   row['Mounts']=[];row['NetworkSettings']={'Networks':{self.projects[e]+'_internal':{}}}
  return row
 def run(self,argv,cwd=None,extra=None,timeout=120):
  self.calls.append((copy.deepcopy(argv),copy.deepcopy(extra)))
  assert argv[0]=='fixture-docker',argv
  args=argv[1:]
  if args[0]=='compose':
   e=next(e for e,p in self.roots.items() if str(p)==args[args.index('--project-directory')+1])
   if args[-3:]==['config','--format','json']:
    value=copy.deepcopy(self.configs[e])
    for service,key in [('api','API_IMAGE'),('web','WEB_IMAGE'),('mcp','MCP_IMAGE')]:
     if extra and key in extra:value['services'][service]['image']=extra[key]
    return json.dumps(value)
   if 'ps' in args:
    service=args[-1]
    return '' if service=='mcp' and not self.present else self.rows[(e,service)]['Id']+'\n'
   raise AssertionError('Mutating Docker command during read-only fixture: '+repr(args))
  if args==['ps','-a','-q','--filter','label=com.docker.compose.project=oa-dev','--filter','label=com.docker.compose.service=mcp']:
   return self.rows[('dev','mcp')]['Id'] if self.present else ''
  if args[:2]==['image','inspect']:
   image=args[-1]
   if '--format' in args:return image+'\n'
   return json.dumps([{'Id':image,'Config':{'Env':['PATH=/usr/bin'],'WorkingDir':'/app','Labels':{'org.opencontainers.image.revision':HEAD,'io.xian.mcp.bundle-sha256':BUNDLE}}}])
  if args[0]=='inspect':
   return json.dumps([next(row for row in self.rows.values() if row['Id']==args[-1])])
  raise AssertionError('Unexpected Docker command: '+repr(args))
 def source(self,with_mcp=True):
  value={'jobId':'a'*32,'environment':'dev','status':'ready','head':HEAD,'images':dict(IMAGES) if with_mcp else {k:IMAGES[k] for k in ('api','web')},'actor':'operator','createdAt':1}
  if with_mcp:value['mcp']={**self.mcp_metadata(IMAGES['mcp'],HEAD),'status':'verified'}
  return value

class Tests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name)
  self.secure=patch.object(engine,'secure',lambda p,directory=False:pathlib.Path(p));self.secure.start()
  self.r=Release(self.root)
 def tearDown(self):self.secure.stop();self.tmp.cleanup()
 def test_real_engine_initialization_selects_oa_only_without_mcp_image(self):
  import os,pwd
  profile={**self.r.profile,'projects':self.r.projects,'roots':{k:str(v) for k,v in self.r.roots.items()},'stateRoot':str(self.root/'private-state'),'baseImages':{}}
  env={'DSH_RELEASE_BROKER':'1','DSH_RELEASE_MYSQL_IMAGE':'mysql@sha256:'+'3'*64,'SUDO_USER':pwd.getpwuid(os.getuid()).pw_name,'SUDO_UID':str(os.getuid())}
  with patch.object(os,'geteuid',return_value=0),patch.object(engine,'validate_stage',return_value=self.r.stage),patch.object(engine,'validate_profile',return_value=profile),patch.dict(os.environ,env,clear=True):
   r=engine.Release(profile)
   self.assertTrue(r.oa_dev('dev'));self.assertFalse(r.mcp_enabled('dev'));self.assertTrue(r.database_enabled())
   self.assertEqual(r.app_services('dev'),('api','web'));self.assertFalse(r.oa_dev('test'))
   os.environ['DSH_RELEASE_PROJECT_ID']='other'
   other=engine.Release(profile);self.assertFalse(other.oa_dev('dev'));self.assertFalse(other.database_enabled())
 def test_oa_only_requires_completed_migration_and_rechecks_orphans(self):
  r=self.r;r.oa_only=True
  with self.assertRaisesRegex(engine.Refused,'OA-only migration required'):r.check({'head':HEAD})
  del r.configs['dev']['services']['mcp']
  with self.assertRaisesRegex(engine.Refused,'OA-only migration required'):r.check({'head':HEAD})
  r.present=False
  override=r.roots['dev']/'compose.override.yaml'
  override.write_text(engine.OVERRIDE_HEADER+'services:\n'+''.join('  '+s+':\n    image: '+img+'\n' for s,img in IMAGES.items()))
  with self.assertRaisesRegex(engine.Refused,'OA-only migration required'):r.check({'head':HEAD})
  override.write_text(override.read_text().split('  mcp:')[0])
  plan=r.check({'head':HEAD});self.assertEqual(plan['deploymentMode'],'oa-only')
  self.assertEqual(set(r.observe('dev')),{'api','web','db'})
  r.present=True
  with self.assertRaisesRegex(engine.Refused,'OA-only migration required'):r.observe('dev')
  self.assertEqual(set(r.observe('test')),{'api','web','db'})
 def test_real_config_snapshot_and_runtime_observation(self):
  self.assertEqual(set(self.r.config_snapshot('dev')['services']),{'api','web','db','mcp'})
  observed=self.r.observe('dev');self.assertTrue(observed['mcp']['healthy']);self.assertTrue(observed['mcp']['present'])
  self.assertEqual(set(self.r.observe('test')),{'api','web','db'})
  self.assertTrue(any(a[1]=='inspect' for a,e in self.r.calls))
 def test_compose_normalization_variants_remain_valid_and_input_unchanged(self):
  value=self.r.configs['dev']['services']['mcp']
  value.update(cpus='0.5',mem_limit=268435456,working_dir='/app',entrypoint=[],security_opt=['no-new-privileges=true'],networks={'internal':{}})
  value['ports'][0].update(published=18767,mode='ingress')
  value['healthcheck'].update(interval=10000000000,timeout=5000000000,start_period=10000000000)
  before=copy.deepcopy(value);self.r.config_snapshot('dev');self.assertEqual(value,before)
 def test_compose_5_1_normalization_with_verified_server_contract(self):
  actual=copy.deepcopy(ADAPTED_COMPOSE_NORMALIZATION)
  for service in ('api','web','db'):actual['services'][service]=self.r.configs['dev']['services'][service]
  self.r.projects['dev']=actual['name'];self.r.configs['dev']=actual
  before=copy.deepcopy(actual);self.assertEqual(self.r.config_snapshot('dev'),before)
  self.assertEqual(self.r.configs['dev'],before)
 def test_non_image_service_configuration_is_not_normalized_away(self):
  value=self.r.configs['dev']['services']['mcp'];value['environment']['MCP_PORT']='18768'
  with self.assertRaisesRegex(engine.Refused,'MCP deployment setup required'):self.r.config_snapshot('dev')
 def test_network_and_legacy_service_sets_are_environment_specific(self):
  self.r.configs['dev']['networks']['internal']['name']='different_internal'
  with self.assertRaises(engine.Refused):self.r.config_snapshot('dev')
  self.r.configs['test']['services']['mcp']=policy.canonical_mcp_service(IMAGES['mcp'])
  with self.assertRaisesRegex(engine.Refused,'Unexpected compose service set'):self.r.config_snapshot('test')
 def test_missing_mcp_container_is_explicit_on_first_compose_plan(self):
  self.r.present=False
  self.assertEqual(self.r.observe('dev')['mcp'],{'present':False,'healthy':False})
  plan=self.r.check({'head':HEAD});self.assertEqual(plan['capabilities'],{'devMcpRelease':2})
  self.assertEqual(plan['deploymentMode'],'compose')
  self.assertFalse(self.r.get('plan',plan['planId'])['previous']['mcp']['present'])
 def test_observe_validates_real_container_configuration(self):
  self.r.rows[('dev','mcp')]['Config']['Env']=['PATH=/usr/bin']
  with self.assertRaisesRegex(engine.Refused,'runtime command or environment drift'):self.r.observe('dev')
 def test_observe_requires_container_identity_and_start_time_evidence(self):
  original=copy.deepcopy(self.r.rows[('dev','mcp')])
  for field,value in [('Id','incomplete'),('StartedAt',None),('StartedAt','not-a-time')]:
   with self.subTest(field=field,value=value):
    row=copy.deepcopy(original);self.r.rows[('dev','mcp')]=row
    if field=='Id':row['Id']=value
    else:row['State'][field]=value
    with self.assertRaises(engine.Refused):self.r.observe('dev')
 def test_both_generations_promote_only_two_images_to_test(self):
  for with_mcp in (False,True):
   source=self.r.source(with_mcp);source['jobId']=('a' if with_mcp else 'b')*32
   self.r.put('job',source['jobId'],source);before=len(self.r.calls)
   result=self.r.promote({'releaseId':source['jobId']});plan=self.r.get('plan',result['planId'])
   self.assertEqual(plan['images'],{k:IMAGES[k] for k in ('api','web')});self.assertNotIn('mcpRequired',plan)
   self.assertFalse(any('mcp' in a or (e and 'MCP_IMAGE' in e) for a,e in self.r.calls[before:]))
 def test_compose_restore_binds_metadata_and_old_history_remains_readable(self):
  old=self.r.source(False);self.r.put('job',old['jobId'],old)
  self.assertTrue(self.r.promotion_source(old));self.assertEqual(self.r.public_job(old)['status'],'delivered')
  with self.assertRaises(engine.Refused):self.r.restore({'environment':'dev','jobId':old['jobId']})
  source=self.r.source();source['jobId']='c'*32;self.r.put('job',source['jobId'],source)
  result=self.r.restore({'environment':'dev','jobId':source['jobId']})
  self.assertEqual(self.r.get('plan',result['planId'])['images'],IMAGES)
  source['mcp']['bundleSha256']='6'*64
  with self.assertRaisesRegex(engine.Refused,'MCP restore snapshot required'):self.r.mcp_candidate(source)
 def test_reconcile_is_read_only_and_does_not_clear_uncertain_record(self):
  source=self.r.source();observed=self.r.observe('dev')
  source.update(status='uncertain',stage='health',previous=observed,observed=observed,appliedFingerprint=engine.digest(self.r.config_snapshot('dev')))
  source['mcp']['reconnectRequired']=True;self.r.put('job',source['jobId'],source)
  before=(self.r.state/('job-'+source['jobId']+'.json')).read_bytes();self.r.calls.clear()
  result=self.r.reconcile({'jobId':source['jobId']})
  self.assertTrue(result['readOnly']);self.assertTrue(result['matchesRecordedMcp']);self.assertTrue(result['matchesRecordedCompose'])
  self.assertEqual(result['status'],'uncertain');self.assertFalse(result['mcp']['reconnectRequired'])
  self.assertEqual((self.r.state/('job-'+source['jobId']+'.json')).read_bytes(),before)
  self.assertTrue(self.r.get('job',source['jobId'])['mcp']['reconnectRequired'])
  self.assertFalse(any(any(action in a for action in ('up','start','restart','stop','build')) for a,e in self.r.calls))
 def test_unhealthy_mcp_cannot_match_recorded_release(self):
  source=self.r.source();observed=self.r.observe('dev');source['previous']=observed
  self.r.rows[('dev','mcp')]['State']['Health']['Status']='unhealthy'
  current=self.r.observe('dev');self.assertFalse(self.r.matches(source,current))
  with self.assertRaisesRegex(engine.Refused,'runtime drift'):self.r.verify_mcp(source['mcp'],HEAD,current)
 def test_same_process_health_recovery_does_not_report_session_restart(self):
  source=self.r.source();current=self.r.observe('dev');previous=copy.deepcopy(current)
  previous['mcp']['healthy']=False
  result=self.r.verify_mcp(source['mcp'],HEAD,current,previous)
  self.assertFalse(result['reconnectRequired'])
  previous['mcp']['startedAt']='2026-12-22T00:00:00Z'
  self.assertTrue(self.r.verify_mcp(source['mcp'],HEAD,current,previous)['reconnectRequired'])
 def test_broker_root_setting_is_not_in_profile_and_is_legacy_only(self):
  stage=self.root/'broker-stage';stage.mkdir()
  (stage/'script.py').write_text('import json,os\nprint(json.dumps({"mcp":os.environ.get("DSH_RELEASE_MCP_IMAGE"),"mysql":os.environ.get("DSH_RELEASE_MYSQL_IMAGE")}))\n')
  profile=copy.deepcopy(self.r.profile);original=copy.deepcopy(profile)
  with patch.object(broker,'PROJECT_ID',None):
   self.assertEqual(broker.execute(stage,profile,'overview',{},'operator',1001,PIN,mcp_python_image=PIN)['mcp'],PIN)
   self.assertIsNone(broker.execute(stage,profile,'overview',{},'operator',1001,PIN)['mcp'])
  with patch.object(broker,'PROJECT_ID','other'):
   self.assertIsNone(broker.execute(stage,profile,'overview',{},'operator',1001,PIN,mcp_python_image=PIN)['mcp'])
  self.assertEqual(profile,original)
 def test_broker_accepts_old_config_without_changing_profile_digest(self):
  config_path=self.root/'broker.json';config_path.write_text('{}');config_path.chmod(0o600)
  profile={'repository':'ssal-team/xian-oa','branch':'dev','target':{'alias':'oa','host':'example.test','user':'operator','port':22},'roots':{'dev':'/opt/oa-dev','test':'/opt/oa-test'},'projects':{'dev':'oa-dev','test':'oa-test'},'stateRoot':'/opt/oa-state','allowedNames':{'dev':['Member'],'test':['Manager']},'baseImages':{k:PIN for k in ('node','mavenJava21','java','nginx')}}
  original=engine.digest(profile)
  value={'profile':profile,'allowedUsers':{'dev':['operator'],'test':[]},'mysqlImage':PIN}
  account=type('Account',(),{'pw_uid':1001})()
  with patch.object(broker,'CONFIG',config_path),patch.object(broker,'private',lambda p,directory=False:p),patch.object(broker,'read_json',side_effect=lambda p:copy.deepcopy(value)),patch.object(broker.os,'geteuid',return_value=0),patch.object(broker.runpy,'run_path',return_value={'validate_profile':engine.validate_profile}),patch.object(broker.pwd,'getpwnam',return_value=account):
   self.assertNotIn('mcpPythonImage',broker.load_config())
   value['mcpPythonImage']=PIN
   self.assertEqual(broker.load_config()['mcpPythonImage'],PIN)
  self.assertEqual(engine.digest(profile),original)

unittest.main(argv=['compose-integration'],verbosity=2)
`;

test('Compose MCP cross-module integration uses isolated process boundaries', () => {
  const result = spawnSync('python3', ['-I', '-B', '-c', fixture, directory], {
    cwd: directory, encoding: 'utf8', timeout: 30000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 17 tests/);
});
