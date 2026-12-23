import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Exercise real plan, config/observation, start, worker, restore and public job code.
// No Docker, network, checkout or shared state: all external calls are fakes.
const source = fileURLToPath(new URL('./temporary-release.py', import.meta.url));
const fixture = String.raw`
import contextlib, importlib.util, json, pathlib, sys, tempfile, unittest
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('release',sys.argv[1])
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
HEAD='a'*40
def image(digit):return 'sha256:'+digit*64
OLD={'api':image('1'),'web':image('2')}
NEW={'api':image('4'),'web':image('5')}

class Local(m.Release):
 def __init__(self,root):
  self.state=root/'state';self.stage=root/'stage';self.entry=self.stage/'script.py'
  self.projects={'dev':'xian-oa-dev','test':'xian-oa-test'}
  self.roots={env:root/env for env in self.projects}
  for path in [self.state,self.stage,*self.roots.values()]:path.mkdir()
  self.profile={'repository':'example/oa','branch':'dev'};self.profile_id='profile';self.user='operator'
  self.config={'docker':'fake-docker'};self.env={};self.keep_stage=False
  self.broker=True;self.project_id=None;self.oa_only=True
  self.images={env:{**OLD,'db':image('8')} for env in self.projects}
  self.orphan=False;self.configured=False;self.applied=[];self.builds=0
 def database_enabled(self):return False
 def lock(self,*args,**kwargs):return contextlib.nullcontext()
 def spawn(self,key,token):pass
 def checkout(self,key,head):return contextlib.nullcontext((self.stage,head))
 def build(self,repo,head,key):
  self.builds+=1
  return dict(NEW)
 def run(self,argv,**kwargs):
  assert argv[0]=='fake-docker'
  if argv[1]=='ps':
   assert argv[2:]==['-a','-q','--filter','label=com.docker.compose.project=xian-oa-dev','--filter','label=com.docker.compose.service=mcp']
   return 'orphan' if self.orphan else ''
  if argv[1]=='image':
   assert argv[-1] in (*OLD.values(),*NEW.values())
   return argv[-1]
  assert argv[1]=='inspect'
  env,service=argv[2].split(':')
  labels={'com.docker.compose.project':self.projects[env],'com.docker.compose.service':service}
  return json.dumps([{'Id':argv[2],'Image':self.images[env][service],'Config':{'Labels':labels},
                      'State':{'Running':True,'Health':{'Status':'healthy'}}}])
 def compose(self,env,args,images=None,override=False):
  if args[0]=='config':
   services={s:{'image':v} for s,v in {**self.images[env],**(images or {})}.items()}
   services['web']['volumes']=[{'type':'bind','source':str(self.roots[env]/'nginx.conf'),
       'target':'/etc/nginx/conf.d/default.conf','read_only':True}]
   if self.configured:services['mcp']={'image':image('3')}
   return json.dumps({'services':services})
  if args[0]=='ps':return env+':'+args[-1]
  assert args==['up','-d','--no-deps','--no-build','--pull','never','api','web']
  assert set(images)=={'api','web'} and override
  self.images[env].update(images);self.applied.append((env,dict(images)))
  return ''

class Tests(unittest.TestCase):
 def setUp(self):
  tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup);self.r=Local(pathlib.Path(tmp.name))
  for p in (patch.object(m,'secure',lambda path,directory=False:pathlib.Path(path)),
            patch.object(m,'verify_bundle',return_value=None),patch.object(m,'process_identity',return_value=None)):
   p.start();self.addCleanup(p.stop)
 def plan(self):return self.r.check({'head':HEAD})
 def start(self,plan,**extra):
  body={'planId':plan['planId'],'confirmation':True,'databaseRiskAccepted':True}
  if plan['environment']=='dev' and plan.get('operation')!='restore':body['bundle']={'path':'unused'}
  job=self.r.start({**body,**extra})
  return self.r.get('job',job['jobId'])
 def work(self,job):
  self.r.worker(job['jobId'],job['workerToken'])
  return self.r.get('job',job['jobId'])
 def deliver(self,plan):
  job=self.work(self.start(plan));self.assertEqual(job['status'],'ready',job)
  self.assertNotIn('mcpRestartAccepted',job);self.assertNotIn('mcp',job)
  self.assertEqual(set(job['observed']),{'api','web','db'})
  return job
 def test_dev_plan_and_worker(self):
  self.assertFalse(self.r.mcp_enabled('dev'));self.assertEqual(self.r.app_services('dev'),('api','web'))
  plan=self.plan();self.assertEqual(plan['capabilities'],{'oaOnlyRelease':1});self.assertEqual(plan['deploymentMode'],'oa-only')
  with self.assertRaises(m.Refused):self.start(plan,mcpRestartAccepted=True)
  job=self.deliver(plan);public=self.r.public_job(job)
  self.assertEqual(public['deploymentMode'],'oa-only');self.assertNotIn('mcp',public)
  self.assertEqual(self.r.applied,[('dev',NEW)])
  self.assertNotIn('mcp:',(self.r.roots['dev']/'compose.override.yaml').read_text())
  accepted=self.r.accept({'jobId':job['jobId'],'confirmation':True})
  self.assertTrue(accepted['accepted']);self.assertEqual(accepted['deploymentMode'],'oa-only')
 def test_uncertain_joint_change_cannot_be_cleared_by_oa_restore(self):
  first=self.deliver(self.plan());key='f'*32
  old={'jobId':key,'environment':'dev','status':'uncertain','stage':'mcp-applying','mcp':{'status':'uncertain'}}
  self.r.put('job',key,old)
  for plan in (self.plan(),self.r.restore({'environment':'dev','jobId':first['jobId']})):
   with self.assertRaisesRegex(m.Refused,'Unresolved joint release'):self.start(plan)
  self.assertEqual(self.r.get('job',key),old)
 def test_historical_and_current_restore(self):
  first=self.deliver(self.plan());key='b'*32
  old={'jobId':key,'environment':'dev','head':'b'*40,'status':'ready','images':{**OLD,'mcp':image('3')}}
  self.r.put('job',key,old)
  for source,images in ((key,OLD),(first['jobId'],NEW)):
   plan=self.r.restore({'environment':'dev','jobId':source})
   self.assertEqual(plan['deploymentMode'],'oa-only');self.assertEqual(plan['capabilities'],{'oaOnlyRelease':1})
   self.assertEqual(self.r.get('plan',plan['planId'])['images'],images)
   self.assertEqual(self.deliver(plan)['images'],images)
  self.assertEqual(self.r.get('job',key),old);self.assertEqual(self.r.builds,1)
 def test_test_promotion_unchanged(self):
  first=self.deliver(self.plan());plan=self.r.promote({'releaseId':first['jobId']})
  self.assertNotIn('capabilities',plan);self.assertNotIn('deploymentMode',plan)
  job=self.deliver(plan);self.assertNotIn('deploymentMode',self.r.public_job(job))
  self.assertEqual(self.r.applied[-1],('test',NEW))
 def test_configured_or_orphan_mcp_blocks_plan(self):
  self.r.configured=True
  with self.assertRaisesRegex(m.Refused,'OA-only migration required'):self.plan()
  self.r.configured=False;self.r.orphan=True
  with self.assertRaisesRegex(m.Refused,'OA-only migration required'):self.plan()
  with self.assertRaisesRegex(m.Refused,'OA-only migration required'):self.r.observe('dev')
  self.assertFalse(list(self.r.state.glob('plan-*')))
 def test_orphan_after_start_blocks_worker(self):
  job=self.start(self.plan());self.r.orphan=True
  self.assertEqual(self.work(job)['status'],'failed');self.assertEqual(self.r.builds,0);self.assertFalse(self.r.applied)
 def test_stale_joint_plan_rejected(self):
  plan=self.plan();stored=self.r.get('plan',plan['planId']);stored.pop('deploymentMode');stored['mcpRequired']=True
  self.r.put('plan',plan['planId'],stored)
  with self.assertRaises(m.Refused):self.start(plan)
  self.assertFalse(list(self.r.state.glob('job-*')))

unittest.main(argv=['fixture'],verbosity=2)
`;

test('OA-only release, history restore, migration guard and test isolation', () => {
  const result = spawnSync('python3', ['-I', '-B', '-c', fixture, source], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 7 tests/);
});
