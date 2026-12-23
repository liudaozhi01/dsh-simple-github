import test from 'node:test';
import assert from 'node:assert/strict';
import { errorFeedback, isWorkflowScopeDenied, pushFailureMessage, WORKFLOW_SCOPE_MESSAGE } from './error-feedback.js';

const stderr="To https://github.com/ssal-team/XiAN-OA.git\n ! [remote rejected] dev -> dev (refusing to allow an OAuth App to create or update workflow `.github/workflows/mcp-contract.yml` without `workflow` scope)\nerror: failed to push some refs to 'https://github.com/ssal-team/XiAN-OA.git'";

test('full workflow scope stderr and legacy wrapping receive explicit authorization guidance',()=>{
 const legacy='推送未确认完成，本地提交可能已保存：推送失败：本地提交已保留。请刷新并同步 dev、解决冲突后重试；不要强推。详情：'+stderr;
 for(const value of [stderr,legacy,stderr.toUpperCase(),stderr.replaceAll('\n','\r\n'),stderr.replace('an OAuth App to create or update workflow','a Personal Access Token\n to create or update workflow').replace('without `workflow` scope','without\n "workflow" scope')]) {
  const feedback=errorFeedback(value);
  assert.equal(isWorkflowScopeDenied(value),true);assert.equal(feedback.code,'WORKFLOW_SCOPE_REQUIRED');
  assert.equal(feedback.message,WORKFLOW_SCOPE_MESSAGE);assert.equal(feedback.detail,value);
  assert.match(feedback.message,/GitHub 已拒绝本次推送/);assert.match(feedback.message,/不是合并冲突/);
  assert.match(feedback.message,/确认是否补充该权限/);assert.match(feedback.message,/不会自动申请权限或重试/);
  assert.doesNotMatch(feedback.message,/UNCLASSIFIED|同步 dev|解决冲突|未确认|不确定/);
 }
 assert.equal(pushFailureMessage(new Error(stderr)),stderr);
});

test('explicit workflow denial takes priority over generic access and connection wording and stays redacted',()=>{
 const feedback=errorFeedback(stderr+'\nHTTP 403; connection reset\nhttps://user:password@github.com/team/repo?access_token=private\nAuthorization: Bearer hidden-secret\nghp_secret github_pat_secret token=another-secret');
 assert.equal(feedback.code,'WORKFLOW_SCOPE_REQUIRED');
 assert.doesNotMatch(feedback.detail,/user:password|access_token=private|hidden-secret|ghp_secret|github_pat_secret|another-secret/);
 assert.match(feedback.detail,/mcp-contract\.yml/);
});

test('network uncertainty, actual conflicts, branch protections and unrelated workflow mentions retain their behavior',()=>{
 for(const [message,code] of [
  ['fatal: unable to access https://github.com/team/repo: Failed to connect','CONNECTION_FAILED'],
  ['Command timed out','CONNECTION_FAILED'],
  ['Resolve merge conflicts first','CONFLICT_UNRESOLVED'],
  ['! [rejected] dev -> dev (non-fast-forward)','PUSH_REJECTED'],
  ['HTTP 403: Resource not accessible by integration','ACCESS_DENIED'],
  ['remote: error: GH006: Protected branch update failed for refs/heads/dev.','UNCLASSIFIED'],
  ['workflow .github/workflows/check.yml: non-fast-forward','PUSH_REJECTED'],
  ['refusing to allow an OAuth App to create or update workflow: repository rule violation','UNCLASSIFIED'],
  ['Unexpected failure','UNCLASSIFIED'],
 ]) {
  assert.equal(isWorkflowScopeDenied(message),false);
  assert.equal(errorFeedback(message).code,code);
  assert.equal(pushFailureMessage(new Error(message)),'推送未确认完成，本地提交可能已保存：'+message);
 }
 assert.match(errorFeedback('Command timed out').message,/先核对结果/);
 assert.match(errorFeedback('non-fast-forward').message,/同步协作分支/);
});
