import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// All process/network/container integrations are replaced; only isolated temp files mutate.
const source = fileURLToPath(new URL('./temporary-release.py', import.meta.url));
const fixture = String.raw`
import contextlib, importlib.util, itertools, json, pathlib, tempfile, unittest, sys
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('release',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
H='a'*40
OLD={'api':'sha256:'+'1'*64,'web':'sha256:'+'2'*64,'mcp':'sha256:'+'3'*64}
NEW={'api':'sha256:'+'4'*64,'web':'sha256:'+'5'*64,'mcp':'sha256:'+'6'*64}
PIN='python@sha256:'+'9'*64
D='c'*64
class Helper:
 def __init__(self,owner):self.owner=owner
 def artifact_metadata(self,release,image,head):
  self.owner.events.append('mcp-metadata')
  if self.owner.fail=='metadata':raise RuntimeError('private-artifact')
  value={'head':head,'imageId':image,'bundleSha256':self.owner.bundle}
  if self.owner.fail=='head':value['head']='d'*40
  if self.owner.fail=='image':value['imageId']=OLD['mcp']
  return value
class Fake(m.Release):
 def __init__(self,root):
  self.state=root/'state';self.state.mkdir();self.stage=root/'stage';self.stage.mkdir();self.entry=self.stage/'script.py'
  self.roots={env:root/env for env in ('dev','test')}
  self.projects={'dev':'xian-oa-dev','test':'xian-oa-test'}
  for path in self.roots.values():path.mkdir()
  self.profile={'repository':'example/oa','branch':'dev'};self.user='operator';self.env={'DSH_RELEASE_MCP_IMAGE':PIN};self.profile_id='profile'
  self.images={'dev':dict(OLD),'test':{s:OLD[s] for s in ('api','web')}};self.events=[];self.calls=[];self.fail=None;self.keep_stage=False
  self.broker=True;self.project_id=None;self.checkout_active=False;self.helper=Helper(self);self.bundle=D;self.mcp_present=True;self.started='2026-12-23T00:00:01Z';self.restart=0
 def database_enabled(self):return False
 def mcp_compose(self):return self.helper
 @contextlib.contextmanager
 def lock(self,*args,**kw):yield
 def active_override(self,env):return (self.roots[env]/'compose.override.yaml').exists()
 def config_snapshot(self,env,images=None,override=False):
  if self.fail=='preflight':raise m.Refused('private-config')
  values=dict(self.images[env])
  if images is not None:values.update(images)
  elif override:
   lines=(self.roots[env]/'compose.override.yaml').read_text().splitlines()
   for n,line in enumerate(lines):
    if line.startswith('    image: '):values[lines[n-1].strip().rstrip(':')]=line.strip()[7:]
  value={'services':{s:{'image':values[s]} for s in self.app_services(env)}}
  value['services']['db']={'image':'existing-db'}
  if self.fail=='config-drift' and images:value['services']['api']['privileged']=True
  return value
 def observe(self,env):
  result={s:{'containerId':s+'-container','imageId':self.images[env][s],'healthy':True} for s in self.app_services(env)}
  result['db']={'containerId':'db','imageId':'sha256:'+'8'*64,'healthy':True}
  if 'mcp' in result:
   if self.mcp_present:result['mcp'].update(containerId='a'*64,present=True,startedAt=self.started,restartCount=self.restart)
   else:result['mcp']={'present':False,'healthy':False}
  if self.calls and self.fail=='unhealthy':result['mcp']['healthy']=False
  if self.calls and self.fail=='db-change':result['db']['containerId']='changed'
  if self.calls and self.fail=='wrong-image':result['mcp']['imageId']=OLD['mcp']
  if self.calls and self.fail in ('up-unobserved','missing-evidence'):result['mcp']['startedAt']=''
  return result
 def inspect_images(self,images):
  assert set(images) in ({'api','web'},{'api','web','mcp'})
  if self.fail=='missing-image':raise m.Refused('missing local image')
 def spawn(self,key,token):self.events.append('spawn')
 @contextlib.contextmanager
 def checkout(self,key,head):
  self.checkout_active=True
  try:yield self.stage,head
  finally:self.checkout_active=False
 def build(self,repo,head,key):
  assert self.checkout_active
  self.events.append('build')
  if self.fail=='build':raise m.Refused('private-build')
  value={s:NEW[s] for s in self.app_services('dev')}
  if self.fail=='build-set':value.pop('mcp')
  if self.fail=='build-drift':self.started='external-restart'
  return value
 def compose(self,env,args,images=None,override=False):
  assert args==['up','-d','--no-deps','--no-build','--pull','never',*self.app_services(env)]
  self.events.append('compose-up');self.calls.append((env,args,dict(images)))
  self.images[env]=dict(images)
  if 'mcp' in images:
   self.mcp_present=True
   if self.fail not in ('no-restart','up-no-restart'):self.started='2026-12-23T00:00:'+str(len(self.calls)+1).zfill(2)+'Z'
  if self.fail in ('up','up-no-restart','up-unobserved'):raise m.Refused('private-up-failure')
  return ''
 def deployment_failure_details(self,job):return []
class Tests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name);self.r=Fake(self.root)
  self.patches=[patch.object(m,'secure',lambda p,directory=False:pathlib.Path(p)),patch.object(m,'verify_bundle',lambda *a:None),patch.object(m,'process_identity',return_value=None),patch.object(m.time,'sleep',lambda *a:None),patch.object(m.time,'monotonic',side_effect=itertools.count(0,181))]
  for p in self.patches:p.start()
 def tearDown(self):
  for p in reversed(self.patches):p.stop()
  self.tmp.cleanup()
 def plan(self):return self.r.check({'head':H})
 def test_actual_network_policy_preserves_existing_internal_network(self):
  from types import SimpleNamespace
  config=self.r.config_snapshot('dev')
  config['services']['web']['volumes']=[{'type':'bind','source':str(self.r.roots['dev']/'nginx.conf'),'target':'/etc/nginx/conf.d/default.conf','read_only':True}]
  helper=SimpleNamespace(validate_mcp_service=lambda *args:None)
  with patch.object(self.r,'mcp_compose',return_value=helper),patch.object(self.r,'compose',side_effect=lambda *args,**kw:json.dumps(config)):
   for value in ({'internal':{'name':'xian-oa-dev_internal'}},{'internal':{'name':'xian-oa-dev_internal','ipam':{}}}):
    config['networks']=value;self.assertEqual(m.Release.config_snapshot(self.r,'dev'),config)
   for value in ({'default':{'name':'xian-oa-dev_default'}},{'internal':{'name':'xian-oa-dev_internal','ipam':{'driver':'custom'}}},{'internal':{'name':'other_internal'}}):
    config['networks']=value
    with self.assertRaisesRegex(m.Refused,'MCP deployment setup required'):m.Release.config_snapshot(self.r,'dev')
 def start(self,plan,**extra):
  body={'planId':plan['planId'],'confirmation':True,'databaseRiskAccepted':True}
  stored=self.r.get('plan',plan['planId'])
  if self.r.mcp_enabled(stored['environment']):body['mcpRestartAccepted']=True
  if stored['environment']=='dev' and stored.get('operation')!='restore':body['bundle']={'path':'unused'}
  return self.r.start({**body,**extra})
 def work(self,job):
  stored=self.r.get('job',job['jobId']);self.r.worker(job['jobId'],stored['workerToken']);return self.r.get('job',job['jobId'])
 def release(self):return self.work(self.start(self.plan()))
 def test_capability_requires_compose_mode(self):
  plan=self.plan();self.assertEqual(plan['capabilities'],{'devMcpRelease':2});self.assertEqual(plan['deploymentMode'],'compose')
 def test_initial_absent_mcp_is_explicitly_observed_then_created(self):
  self.r.mcp_present=False;plan=self.plan();self.assertEqual(self.r.get('plan',plan['planId'])['previous']['mcp'],{'present':False,'healthy':False})
  result=self.work(self.start(plan));self.assertEqual(result['status'],'ready');self.assertTrue(result['observed']['mcp']['present'])
 def test_setup_failure_has_fixed_error_and_no_plan(self):
  self.r.fail='preflight'
  with self.assertRaisesRegex(m.Refused,'^MCP deployment setup required$'):self.plan()
  self.assertEqual(list(self.r.state.glob('plan-*')),[]);self.assertEqual(self.r.calls,[])
 def test_missing_python_pin_blocks_fresh_plan(self):
  self.r.env.clear()
  with self.assertRaisesRegex(m.Refused,'^MCP deployment setup required$'):self.plan()
 def test_consent_is_strict_true(self):
  plan=self.plan()
  for value in (False,1,'true',None):
   with self.assertRaises(m.Refused):self.start(plan,mcpRestartAccepted=value)
  self.assertEqual(list(self.r.state.glob('job-*')),[])
 def test_start_rechecks_setup(self):
  plan=self.plan();self.r.fail='preflight'
  with self.assertRaisesRegex(m.Refused,'^MCP deployment setup required$'):self.start(plan)
  self.assertNotIn('spawn',self.r.events)
 def test_worker_rechecks_setup_before_build(self):
  job=self.start(self.plan());self.r.fail='preflight';result=self.work(job)
  self.assertEqual(result['status'],'failed');self.assertNotIn('build',self.r.events);self.assertEqual(self.r.calls,[])
 def test_worker_requires_persisted_consent(self):
  job=self.start(self.plan());stored=self.r.get('job',job['jobId']);stored.pop('mcpRestartAccepted');self.r.put('job',job['jobId'],stored)
  self.assertEqual(self.work(job)['status'],'failed');self.assertEqual(self.r.calls,[])
 def test_single_up_includes_exact_three_images(self):
  result=self.release();self.assertEqual(result['status'],'ready');self.assertEqual(result['images'],NEW);self.assertEqual(len(self.r.calls),1)
  self.assertEqual(self.r.calls[0][1][-3:],['api','web','mcp']);self.assertEqual(result['mcp']['status'],'verified');self.assertEqual(result['mcp']['imageId'],NEW['mcp']);self.assertEqual(result['mcp']['bundleSha256'],D)
  self.assertTrue(result['mcp']['reconnectRequired']);self.assertEqual(result['mcp']['authAcceptance'],'pending-reconnect')
 def test_override_only_changes_three_images(self):
  result=self.release();text=(self.r.roots['dev']/'compose.override.yaml').read_text();self.assertEqual(text.count('image:'),3);self.assertNotIn('db:',text)
 def test_same_images_no_container_restart_needs_no_reconnect(self):
  first=self.release();self.r.fail='no-restart';restored=self.work(self.start(self.r.restore({'environment':'dev','jobId':first['jobId']})))
  self.assertEqual(restored['status'],'ready');self.assertFalse(restored['mcp']['reconnectRequired']);self.assertFalse(restored['mcp']['restartUncertain'])
  self.assertFalse(self.r.reconcile({'jobId':restored['jobId']})['mcp']['reconnectRequired'])
 def test_prepare_checks_provenance_before_up(self):
  self.r.fail='metadata';result=self.release();self.assertEqual(result['status'],'failed');self.assertEqual(self.r.calls,[])
 def test_wrong_artifact_head_blocks_up(self):
  self.r.fail='head';self.assertEqual(self.release()['status'],'failed');self.assertEqual(self.r.calls,[])
 def test_build_missing_mcp_blocks_up(self):
  self.r.fail='build-set';self.assertEqual(self.release()['status'],'failed');self.assertEqual(self.r.calls,[])
 def test_fingerprint_and_observed_rechecked_after_build(self):
  self.r.fail='build-drift';self.assertEqual(self.release()['status'],'failed');self.assertEqual(self.r.calls,[])
 def test_nonimage_override_drift_never_reaches_up(self):
  self.r.fail='config-drift';result=self.release();self.assertEqual(result['status'],'uncertain');self.assertEqual(self.r.calls,[])
  self.assertFalse(result['mcp']['reconnectRequired']);self.assertFalse(result['mcp']['restartUncertain'])
 def test_one_up_failure_is_durable_uncertain_without_retry(self):
  self.r.fail='up';result=self.release();self.assertEqual(result['status'],'uncertain');self.assertEqual(result['mcp']['status'],'uncertain');self.assertEqual(len(self.r.calls),1)
  self.assertNotIn('private',json.dumps(self.r.public_job(result)))
  with self.assertRaisesRegex(m.Refused,'explicit bound restore'):self.start(self.plan())
 def test_up_failure_with_known_unchanged_process_does_not_claim_restart(self):
  self.r.fail='up-no-restart';result=self.release();self.assertEqual(result['status'],'uncertain');self.assertFalse(result['mcp']['reconnectRequired']);self.assertFalse(result['mcp']['restartUncertain'])
 def test_up_failure_without_runtime_evidence_marks_only_restart_unknown(self):
  self.r.fail='up-unobserved';result=self.release();self.assertEqual(result['status'],'uncertain');self.assertFalse(result['mcp']['reconnectRequired']);self.assertTrue(result['mcp']['restartUncertain'])
 def test_missing_runtime_identity_cannot_be_verified(self):
  result=self.release();current=self.r.observe('dev')
  for field,value in [('containerId',''),('containerId','short'),('startedAt',''),('startedAt','2026-13-23T00:00:00Z')]:
   changed={**current,'mcp':{**current['mcp'],field:value}}
   with self.assertRaisesRegex(m.Refused,'runtime identity evidence required'):self.r.verify_mcp(result['mcp'],H,changed,result['previous'])
 def test_post_up_missing_identity_stays_uncertain(self):
  self.r.fail='missing-evidence';result=self.release();self.assertEqual(result['status'],'uncertain');self.assertFalse(result['mcp']['reconnectRequired']);self.assertTrue(result['mcp']['restartUncertain'])
 def test_partial_success_unhealthy_mcp_is_uncertain(self):
  self.r.fail='unhealthy';result=self.release();self.assertEqual(result['status'],'uncertain');self.assertEqual(len(self.r.calls),1)
 def test_exact_mcp_image_required(self):
  self.r.fail='wrong-image';self.assertEqual(self.release()['status'],'uncertain')
 def test_database_observation_must_remain_identical(self):
  self.r.fail='db-change';self.assertEqual(self.release()['status'],'uncertain')
 def test_reconcile_read_only_and_revalidates_metadata(self):
  result=self.release();before=self.r.get('job',result['jobId']);count=len(self.r.calls)
  checked=self.r.reconcile({'jobId':result['jobId']});self.assertTrue(checked['matchesRecordedMcp']);self.assertTrue(checked['readOnly']);self.assertEqual(len(self.r.calls),count);self.assertEqual(before,self.r.get('job',result['jobId']))
  self.r.bundle='f'*64;checked=self.r.reconcile({'jobId':result['jobId']});self.assertFalse(checked['matchesRecordedMcp']);self.assertEqual(checked['mcp']['status'],'uncertain')
 def test_restart_requires_reconnect_on_readonly_reconcile(self):
  result=self.release();stored=self.r.get('job',result['jobId']);stored['mcp']['reconnectRequired']=False;self.r.put('job',result['jobId'],stored)
  self.r.restart+=1;self.assertTrue(self.r.reconcile({'jobId':result['jobId']})['mcp']['reconnectRequired']);self.assertFalse(self.r.get('job',result['jobId'])['mcp']['reconnectRequired'])
 def test_accept_revalidates_artifact(self):
  result=self.release();self.r.bundle='f'*64
  with self.assertRaisesRegex(m.Refused,'Dev MCP acceptance'):self.r.accept({'jobId':result['jobId'],'confirmation':True})
  self.assertEqual(list(self.r.state.glob('release-*')),[])
 def test_accept_preserves_pending_auth(self):
  result=self.release();accepted=self.r.accept({'jobId':result['jobId'],'confirmation':True});self.assertTrue(accepted['accepted']);self.assertEqual(accepted['mcp']['authAcceptance'],'pending-reconnect')
 def test_legacy_two_image_restore_is_rejected(self):
  self.r.put('job','b'*32,{'jobId':'b'*32,'environment':'dev','status':'ready','head':H,'images':{s:OLD[s] for s in ('api','web')},'actor':'operator','createdAt':1})
  with self.assertRaises(m.Refused):self.r.restore({'environment':'dev','jobId':'b'*32})
  self.assertEqual(list(self.r.state.glob('plan-*')),[])
 def test_three_image_without_metadata_restore_is_rejected(self):
  result=self.release();result.pop('mcp');self.r.put('job',result['jobId'],result)
  with self.assertRaisesRegex(m.Refused,'^MCP restore snapshot required$'):self.r.restore({'environment':'dev','jobId':result['jobId']})
 def test_bound_restore_uses_exact_artifacts_without_build_or_pin(self):
  first=self.release();count=self.r.events.count('build');self.r.env.clear();plan=self.r.restore({'environment':'dev','jobId':first['jobId']});result=self.work(self.start(plan))
  self.assertEqual(result['status'],'ready');self.assertEqual(result['images'],first['images']);self.assertEqual(self.r.events.count('build'),count)
 def test_restore_revalidates_metadata_at_start(self):
  first=self.release();plan=self.r.restore({'environment':'dev','jobId':first['jobId']});self.r.bundle='f'*64
  with self.assertRaisesRegex(m.Refused,'^MCP restore snapshot required$'):self.start(plan)
 def test_restore_binding_rejects_wrong_head_and_image(self):
  first=self.release()
  for field,value in [('head','d'*40),('imageId',OLD['mcp']),('deploymentMode','systemd')]:
   source=dict(first);source['mcp']={**first['mcp'],field:value}
   with self.assertRaisesRegex(m.Refused,'^MCP restore snapshot required$'):self.r.mcp_candidate(source)
 def test_restore_can_clear_failed_joint_release(self):
  first=self.release();self.r.fail='up';failed=self.release();self.r.fail=None
  restored=self.work(self.start(self.r.restore({'environment':'dev','jobId':first['jobId']})));self.assertEqual(restored['status'],'ready');self.assertIn(failed['jobId'],restored['recoveredMaintenance']);self.assertEqual(self.release()['status'],'ready')
 def test_test_promotion_strips_mcp_and_requires_no_consent(self):
  first=self.release();count=self.r.events.count('mcp-metadata');plan=self.r.promote({'releaseId':first['jobId']});self.assertNotIn('capabilities',plan);self.assertEqual(set(self.r.get('plan',plan['planId'])['images']),{'api','web'})
  with self.assertRaises(m.Refused):self.start(plan,mcpRestartAccepted=True)
  result=self.work(self.start(plan));self.assertEqual(result['status'],'ready');self.assertNotIn('mcp',result);self.assertEqual(self.r.events.count('mcp-metadata'),count);self.assertEqual(self.r.calls[-1][1][-2:],['api','web'])
 def test_legacy_two_image_dev_still_promotes_to_test(self):
  key='b'*32;self.r.put('job',key,{'jobId':key,'environment':'dev','status':'ready','head':H,'images':{s:OLD[s] for s in ('api','web')}})
  result=self.work(self.start(self.r.promote({'releaseId':key})));self.assertEqual(result['status'],'ready');self.assertNotIn('mcp',result)
 def test_generic_projects_keep_two_image_protocol(self):
  for broker,project in ((False,None),(True,'another-project')):
   self.r.broker=broker;self.r.project_id=project;plan=self.plan();self.assertNotIn('capabilities',plan);result=self.work(self.start(plan));self.assertEqual(result['status'],'ready');self.assertNotIn('mcp',result)
  self.assertNotIn('mcp-metadata',self.r.events)
 def test_public_snapshot_omits_private_fields(self):
  value=self.release();value['mcp']['token']='secret';value['mcp']['path']='/private';public=self.r.public_job(value);self.assertNotIn('secret',json.dumps(public));self.assertNotIn('path',public['mcp']);self.assertIn('mcp',public['observed'])
 def test_legacy_metadata_never_claims_current_compose(self):
  value=self.release();value['mcp']={'head':H,'manifestSha256':D,'releaseId':'b'*32,'status':'verified','reconnectRequired':True,'restartAttempted':True,'authAcceptance':'pending-reconnect'}
  self.r.put('job',value['jobId'],value);result=self.r.reconcile({'jobId':value['jobId']});self.assertFalse(result['matchesRecordedMcp'])
unittest.main(argv=['fixture'],verbosity=2)
`;
test('Compose release engine binds three images and preserves test/generic isolation', () => {
  const result = spawnSync('python3', ['-I', '-B', '-c', fixture, source], { encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /Ran 40 tests/);
});
