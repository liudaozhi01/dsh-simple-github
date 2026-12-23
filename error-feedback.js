// Presentation only: never infer that a failed request rolled back a Git operation.
export const WORKFLOW_SCOPE_MESSAGE='GitHub 已拒绝本次推送：当前授权缺少 workflow 权限，无法创建或更新工作流文件。这不是合并冲突。请确认是否补充该权限，完成正确授权后再重试；不会自动申请权限或重试。请保留本地提交，不要强推。';
export function isWorkflowScopeDenied(value) {
 return /\brefusing\s+to\s+allow\s+an?\s+(?:OAuth\s+App|Personal\s+Access\s+Token)\s+to\s+create\s+or\s+update\s+workflow\b[\s\S]*?\bwithout\s+[`'"]?workflow[`'"]?\s+scope\b/i.test(String(value||''));
}
export function pushFailureMessage(error) {
 const message=String(error?.message||error||'未知错误');
 return isWorkflowScopeDenied(message)?message:'推送未确认完成，本地提交可能已保存：'+message;
}
export function errorFeedback(value) {
 const raw=String(value||'未知错误');
 const detail=raw
  .replace(/https:\/\/[^\s'"<>]+/gi,url=>url.replace(/\/\/[^/@\s]+:[^/@\s]+@/,'//[已隐藏凭据]@').replace(/([?&](?:token|access_token|password|secret)=)[^&\s]+/gi,'$1[已隐藏]'))
  .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g,'[已隐藏令牌]')
  .replace(/\b(Bearer\s+)\S+/gi,'$1[已隐藏]')
  .replace(/\b((?:password|passwd|token|secret)\s*[:=]\s*)[^\s,;]+/gi,'$1[已隐藏]');
 if(isWorkflowScopeDenied(raw))return {code:'WORKFLOW_SCOPE_REQUIRED',message:WORKFLOW_SCOPE_MESSAGE,detail};
 const githubTarget=/\b(?:[\w-]+\.)*github(?:usercontent)?\.com\b/i.test(raw);
 const githubConnectionMessage='无法连接 GitHub。检查运行 DSH 的电脑的网络，以及 Git 是否走代理。若已发起提交、推送或安装，先核对结果再重试。';
 const rules=[
  [/Repository, branch, HEAD or files changed|Files changed during|Index changed during|Branch changed during|Committed content differs/i,'CODE_CHANGED','项目内容已变化。刷新改动后再试，不要删除本地修改。'],
  [/Another operation is running|Clone already running|已有.*任务正在执行/i,'OPERATION_BUSY','此项目已有任务运行，请等它结束。'],
  [/Missing or invalid CSRF|CSRF token|refresh status/i,'PAGE_EXPIRED','操作凭据已失效，请重新打开面板。'],
  [/Sign in to GitHub first|No authenticated GitHub account|authentication required|not logged into/i,'LOGIN_REQUIRED','请重新登录 GitHub。'],
  [/GitHub CLI \(gh\) is not installed|ENOENT.*gh/i,'GH_MISSING','未找到 GitHub CLI。请在设置中查看安装步骤。'],
  [/HTTP 40[13]|(?:requested URL|URL) returned error:\s*40[13]|permission denied|authentication failed|could not read Username|Resource not accessible/i,'ACCESS_DENIED','访问被拒绝。检查登录账号、仓库权限和本地文件权限。'],
  [/HTTP 404|(?:requested URL|URL) returned error:\s*404|Repository not found/i,'REPOSITORY_NOT_FOUND','找不到仓库，或当前账号无权访问。'],
  [/Could not resolve (?:host|proxy)|Couldn't resolve (?:host|proxy)|ENOTFOUND|ECONNREFUSED|ECONNRESET|Failed to connect|Couldn't connect|connection (?:refused|reset|timed out)|proxyconnect|proxy CONNECT aborted|no such host|Recv failure|Empty reply from server|Failed to fetch|fetch failed|network (?:error|unavailable|unreachable|connection)|NetworkError|TLS|SSL|timed out|TimeoutError/i,'CONNECTION_FAILED',githubTarget?githubConnectionMessage:'连接失败或超时。检查网络和服务状态；若已发起推送或安装，先核对结果。'],
  [/Directory must be absolute|Directory does not exist|Select the exact repository root|ENOENT.*(?:directory|scandir)/i,'PROJECT_DIRECTORY','目录无效。请选择 Git 仓库根目录。'],
  [/Resolve merge conflicts first/i,'CONFLICT_UNRESOLVED','还有合并冲突，请先解决并检查文件。'],
  [/non-fast-forward|fetch first|rejected.*push/i,'PUSH_REJECTED','推送被拒绝。同步协作分支并检查合并结果后再试；不要强制推送。'],
  [/Untracked collision|Ignored\/untracked collision/i,'FILE_COLLISION','本地未跟踪或忽略文件与远程同名。请备份并检查冲突文件。'],
  [/Safe sync|Unsafe sync path|Intent-to-add|skip-worktree|assume-unchanged/i,'SYNC_UNSUPPORTED','当前文件或 Git 配置不支持安全同步。不要重置项目，请把错误详情交给维护者。'],
  [/端口.*已被占用|EADDRINUSE/i,'PORT_BUSY','本地服务端口已被占用。请先停止此前启动的本地环境；若仍失败，请让维护者检查端口占用，不要随意结束其他进程。'],
  [/服务在就绪前退出|本地服务已退出/i,'SERVICE_EXITED','本地服务启动中或运行时退出。请展开「查看本地运行与检查日志」，确认前端还是后端失败，并将末尾错误提供给维护者。'],
  [/本地服务健康检查超时/i,'SERVICE_NOT_READY','本地服务未在规定时间内就绪。请查看运行日志，检查依赖下载、数据库连接和启动错误；不要连续重复启动。'],
  [/进程树清理未确认/i,'STOP_UNCONFIRMED','尚未确认旧服务已完全停止。请先点击「停止本地环境」并查看日志，确认后再启动新任务。']
 ];
 for(const [pattern,code,message] of rules)if(pattern.test(raw))return {code,message,detail};
 // Git may only report an inaccessible URL. Do not label an explicit HTTP response as a network failure.
 if(githubTarget&&/unable to access/i.test(raw)&&!/(?:returned (?:an? )?error|HTTP(?:\/\d(?:\.\d)?)?)\s*[:=]?\s*[45]\d\d\b/i.test(raw))return {code:'CONNECTION_FAILED',message:githubConnectionMessage,detail};
 // Keep useful existing Chinese guidance; hide untranslated command output behind details.
 const chinese=/[\u3400-\u9fff]/.test(raw),english=/\b[A-Za-z]{4,}\s+[A-Za-z]{3,}/.test(raw);
 return {code:'UNCLASSIFIED',message:chinese&&!english?detail:'结果未确认。若已发起提交、推送或安装，先核对结果再重试。',detail};
}
