import http from 'node:http';
import { schemaReviewMessage } from './schema-review-message.js';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { validateReleaseProfile } from './release-profile.js';
import { reportReleaseProgress } from './release-progress.js';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$(?![\s\S])/;
const SHA = /^[a-f0-9]{40}$(?![\s\S])/;
const localFailures = new WeakSet();
const fail = (message, status = 400) => {
  const error = Object.assign(new Error(message), { status });
  localFailures.add(error); return error;
};
// Legacy team entries return exit 1 for public failed jobs because they contain
// an error summary. Only read-only, identity-bound job records may use this
// compatibility path; protocol and authorization errors still fail closed.
const FAILURE_JOB_FIELDS = new Set(['jobId', 'environment', 'deploymentMode', 'stage', 'createdAt', 'head', 'images', 'releaseId', 'actor', 'status', 'accepted', 'updatedAt', 'elapsedSeconds', 'activity', 'mcp', 'observed', 'database', 'errorCode', 'errorSummary', 'errorDetails', 'error', 'maintenance', 'readOnly', 'matchesRecordedImages', 'matchesRecordedCompose', 'matchesRecordedMcp', 'ok', 'deploymentProjectId', 'deploymentProtocolVersion', 'deploymentRepository', 'deploymentBranch']);
const FAILURE_JOB_CODES = new Set(['BUILD_FAILED', 'RELEASE_FAILED', 'DELIVERY_UNCERTAIN', 'DATABASE_RESTORED', 'DATABASE_RESTORE_FAILED']);
function failureJobResponse(action, body, value) {
  if (!['status', 'reconcile'].includes(action) || !value || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !FAILURE_JOB_FIELDS.has(key))) return false;
  if (Object.hasOwn(value, 'ok') && value.ok !== true || !/^[a-f0-9]{32}$(?![\s\S])/.test(value.jobId || '') || body?.jobId !== undefined && value.jobId !== body.jobId) return false;
  if (!['dev', 'test'].includes(value.environment) || !['failed', 'uncertain'].includes(value.status) || value.accepted !== false || !FAILURE_JOB_CODES.has(value.errorCode)) return false;
  if (Object.hasOwn(value, 'deploymentMode') && (value.environment !== 'dev' || value.deploymentMode !== 'oa-only')) return false;
  if (typeof value.errorSummary !== 'string' || !value.errorSummary.trim() || value.errorSummary.length > 4096 || value.error !== value.errorSummary) return false;
  if (typeof value.actor !== 'string' || !value.actor.trim() || value.actor.length > 128 || /[\x00-\x1f\x7f]/.test(value.actor) || typeof value.stage !== 'string' || !value.stage || value.stage.length > 80) return false;
  if (!['createdAt', 'updatedAt', 'elapsedSeconds'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0) || value.updatedAt < value.createdAt) return false;
  if (value.head !== undefined && (typeof value.head !== 'string' || !SHA.test(value.head))) return false;
  if (value.errorDetails !== undefined && (!Array.isArray(value.errorDetails) || value.errorDetails.length > 20 || value.errorDetails.some(detail => typeof detail !== 'string' || detail.length > 4096))) return false;
  if (value.maintenance !== undefined && typeof value.maintenance !== 'boolean') return false;
  if (action === 'reconcile' && (value.readOnly !== true || typeof value.matchesRecordedImages !== 'boolean' || typeof value.matchesRecordedCompose !== 'boolean')) return false;
  if (value.matchesRecordedMcp !== undefined && typeof value.matchesRecordedMcp !== 'boolean') return false;
  return true;
}
const sourceDownloadMessages = Object.freeze({
  GITHUB_SOURCE_DOWNLOAD_TIMEOUT: 'GitHub 源码包下载超时，请检查网络后重新检查发布。',
  GITHUB_SOURCE_DOWNLOAD_NETWORK: 'GitHub 源码包下载失败，请检查网络连接和 GitHub 登录状态后重新检查发布。',
  GITHUB_SOURCE_DOWNLOAD_SIZE: 'GitHub 源码包超过 256 MiB 限制，请缩小源码包后重新检查发布。',
});
function safePreparationMessage(error) {
  return localFailures.has(error) ? error.message : Object.hasOwn(sourceDownloadMessages, error?.code) ? sourceDownloadMessages[error.code] : '本机发布准备失败，请检查源码和本机配置后重新检查发布。';
}
const releaseRefusals = new Map([
  ['State/config too large', '发布入口读取配置或状态文件超过容量限制，请管理员更新受控发布入口；请核对任务状态，不要重复提交发布。'],
  ['Release state too large', '发布入口读取配置或状态文件超过容量限制，请管理员更新受控发布入口；请核对任务状态，不要重复提交发布。'],
  ['Preflight service failure: 预设超管初始化冲突：admin账号已绑定其他人员，请人工核对，不会自动换绑', '发布前检查失败：后端启动失败。预设超管初始化冲突：admin账号已绑定其他人员，请人工核对，不会自动换绑；本次发布尚未启动。'],
  ['Test database recovery failed; manual recovery required before retry', 'test 数据库自动恢复失败，环境仍处于维护中，禁止重试；须由管理员完成恢复和核对后才能重试。'],
  ['Dev release has no bound schema snapshot; publish dev first', '当前 dev 发布记录没有绑定数据库结构快照，请先重新发布 dev，再发布 test；本次未修改 test 数据库。'],
  ['Dev schema changed since verified release; publish dev first', 'dev 数据库结构已不同于已验证版本，请先重新发布 dev，再发布 test；本次未修改 test 数据库。'],
  ['Dev images changed since schema snapshot', '当前 dev 镜像已不同于结构快照绑定版本，请选择当前已验证的 dev 版本；本次未修改 test 数据库。'],
  ['Database schema difference requires manual review; no SQL executed', '数据库结构差异需要人工审查，未执行 SQL、未修改数据库；请联系管理员核对后再发布。'],
  ['Test image-only restore requires database compatibility review', 'test 历史恢复仅切换程序镜像，需要人工审查数据库兼容性；本次恢复尚未启动。'],
  ['Existing services must be healthy', '发布前检查失败：当前环境服务不健康，请先排查并恢复服务；本次发布尚未启动。'],
  ['OA-only migration required', '检测到遗留 MCP 服务配置，请管理员先完成 OA 独立发布迁移，再重新检查。'],
  ['MCP deployment setup required', '服务器仍要求配置 MCP 联合发布，请管理员升级受控发布入口并完成 OA 独立发布迁移。'],
  ['MCP service configuration mismatch', '服务器仍在检查 MCP 联合发布配置，请管理员升级受控发布入口并完成 OA 独立发布迁移。'],
  ['MCP contract verification failed', '旧版联合发布的 MCP 契约校验失败，请管理员升级受控发布入口并完成 OA 独立发布迁移。'],
  ['MCP restart confirmation required', '服务器仍要求确认 MCP 重启，请管理员升级受控发布入口并完成 OA 独立发布迁移。'],
  ['MCP restore snapshot required', '服务器仍要求 MCP 配套快照，请管理员升级受控发布入口并完成 OA 独立发布迁移。'],
  ['Expected one existing container per service', '发布前检查失败：当前环境存在缺失或未运行的服务容器；本次发布尚未启动。'],
  ['Another release operation is active', '服务器已有发布操作正在执行，请先查询状态，不要重复发布。'],
  ['Active worker blocks new deployment', '服务器仍有发布进程或待核验的启动任务，请先查询状态；本次新发布尚未启动。'],
  ['Database recovery blocks new deployment', 'test 数据库维护或恢复尚未完成，请先由管理员核对恢复；本次新发布尚未启动。'],
  ['Unresolved job blocks new deployment', '当前环境有旧的未解决发布任务阻止新部署，请先查询任务状态并只读核对；本次发布尚未启动，不要重复发布。'],
]);
function knownReleaseRefusal(text) {
  if (typeof text !== 'string' || text.length > 65536) return;
  const schema = schemaReviewMessage(text);
  if (schema) return schema;
  const foreignKey = text.match(/Referencing column '([A-Za-z0-9_]+)' and referenced column '([A-Za-z0-9_]+)' in foreign key constraint '([A-Za-z0-9_]+)' are incompatible\./);
  if (foreignKey) return `发布前检查失败：后端启动失败，外键字段类型不兼容（引用字段 ${foreignKey[1]}，被引用字段 ${foreignKey[2]}，约束 ${foreignKey[3]}）。实际错误：${foreignKey[0]} 请先修复数据库结构与代码的兼容问题；本次发布尚未启动。`;
  for (const [source, message] of releaseRefusals) {
    if (text.split(/\r?\n/).some(line => line === source || line.endsWith(': ' + source) || line === message)) return message;
  }
}
function refusalStatus(reason) {
  return ['Unresolved job blocks new deployment', 'Active worker blocks new deployment', 'Database recovery blocks new deployment'].some(key => reason === releaseRefusals.get(key)) ? 409 : 503;
}
const releaseStageLabels = Object.freeze({
  'db-preflight': '数据库发布前检查', 'db-maintenance': '进入数据库维护',
  'db-backup': '备份 test 数据库', 'db-backup-verify': '校验数据库备份',
  'db-backup-cleanup': '清理过期数据库备份', 'db-migrating': '同步数据库结构',
  'db-restoring': '恢复 test 数据库', 'db-restored': '数据库已恢复（发布失败）',
  'db-restore-failed': '数据库恢复失败（维护中，禁止重试）',
  queued: '排队中', preflight: '发布前检查', building: '服务器编译',
  applying: '更新服务', health: '健康检查', 'awaiting-acceptance': '等待验收',
  'mcp-preflight': '检查 MCP 配套发布', 'mcp-preparing': '核对 MCP 配套产物',
  'mcp-applying': '更新 MCP 服务', 'mcp-health': '核验 MCP 运行版本',
});
function unresolvedActivityMessage(job) {
  // Called only for positively verified live activity; historical errors remain
  // visible in status, but are not a reason to block a different release.
  const actor = typeof job.actor === 'string'
    ? Array.from(job.actor.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim()).slice(0, 80).join('') : '';
  const details = [];
  if (typeof job.stage === 'string' && Object.hasOwn(releaseStageLabels, job.stage)) details.push('阶段：' + releaseStageLabels[job.stage]);
  if (Number.isSafeInteger(job.createdAt) && job.createdAt >= 0 && job.createdAt <= 253402300799) details.push('创建时间：' + new Date(job.createdAt * 1000).toISOString());
  return `${actor || '某位成员'}正在发布 ${job.environment}${details.length ? '（' + details.join('；') + '）' : ''}；暂不重复发布`;
}
function object(value, keys) {
  if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).some(k => !keys.includes(k) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, k), 'value'))) throw fail('发布请求字段无效');
  return { ...value };
}
function id(value) { if (typeof value !== 'string' || !ID.test(value)) throw fail('需要有效的任务或发布编号'); }
function bundleInfo(value) {
  if (!value || typeof value.path !== 'string' || !isAbsolute(value.path) || /[\x00-\x1f\x7f]/.test(value.path) || !/^[a-f0-9]{64}$(?![\s\S])/.test(value.sha256 || '') || !Number.isSafeInteger(value.size) || value.size <= 0 || value.size > 256 * 1024 * 1024 || typeof value.cleanup !== 'function') throw fail('源码包元数据无效');
  return { path: value.path, sha256: value.sha256, size: value.size };
}
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64');
const python = code => `sudo -n /usr/bin/python3 -I - <<'DSH_TEMPORARY_RELEASE'\n${code}\nDSH_TEMPORARY_RELEASE`;

/** Production transport: fixed loopback bridge, verified SSH identity, no permanent install.
 * request({profile,action,body,bundle?}) -> remote JSON. bundle is trusted local metadata.
 * bridge/script injection is for local tests only, never HTTP input.
 */
export function createTemporaryReleaseTransport({ port, bridge: injectedBridge, script: injectedScript, team = false, projectId } = {}) {
  if (projectId !== undefined && (!team || typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$(?![\s\S])/.test(projectId))) throw new TypeError('Invalid controlled deployment project ID');
  const entryPath = projectId === undefined ? '/usr/local/libexec/xian-oa-team-entry.py' : `/usr/local/libexec/dsh-release-${projectId}/entry.py`;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('Loopback DSH port required');
  let closed = false;
  const requests = new Set();
  const ensure = () => { if (closed) throw fail('发布连接已关闭', 503); };
  async function bridge(path, { json, file } = {}) {
    ensure();
    if (injectedBridge) return injectedBridge(path, { json, file });
    return new Promise((resolve, reject) => {
      let source, output = '', length = 0, done = false;
      const req = http.request({ hostname: '127.0.0.1', port, path, method: json || file ? 'POST' : 'GET', agent: false, headers: json ? { 'content-type': 'application/json' } : file ? { 'content-type': 'application/octet-stream' } : {} }, res => {
        res.setEncoding('utf8');
        res.on('data', chunk => { length += Buffer.byteLength(chunk); if (length > 1024 * 1024) req.destroy(fail('SSH 响应超过限制', 503)); else output += chunk; });
        res.on('error', finish);
        res.on('end', () => {
          if (res.statusCode !== 200) return finish(fail(res.statusCode === 404
            ? 'SSH 插件接口不存在（HTTP 404）；请安装并启用 SSH 插件，旧版请更新至 0.4.21 或兼容新版'
            : res.statusCode === 403 ? 'SSH 插件接口拒绝本机访问（HTTP 403）；请检查 SSH 插件与 DSH 的兼容性'
            : `SSH 插件接口调用失败（HTTP ${res.statusCode}）；请检查 SSH 连接，旧版请更新至 0.4.21 或兼容新版`, 503));
          try {
            if (!file) {
              let data;
              try { data = JSON.parse(output); } catch { throw fail('SSH 插件接口返回了无效 JSON；请检查 SSH 插件版本，更新后重试读取状态', 503); }
              return finish(null, data);
            }
            const lines = output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
            if (lines.filter(line => line.type === 'result').length !== 1 || lines.at(-1)?.type !== 'result' || lines.at(-1).ok !== true) throw fail('上传未明确成功', 503);
            finish(null, lines.at(-1));
          } catch (error) { finish(error); }
        });
      });
      const timer = setTimeout(() => req.destroy(fail('SSH 超时；请查询状态，不要重试发布', 503)), 240000);
      function finish(error, value) { if (done) return; done = true; clearTimeout(timer); requests.delete(req); source?.destroy(); if (error) { req.destroy(); reject(error); } else resolve(value); }
      requests.add(req); req.on('error', error => finish(localFailures.has(error) ? error : fail('无法连接本机 SSH 插件接口；请确认 SSH 插件已启用，更新或重启后重试读取状态', 503)));
      if (file) { source = createReadStream(file); source.on('error', error => req.destroy(error)); source.pipe(req); }
      else req.end(json ? JSON.stringify(json) : undefined);
    });
  }
  async function host(profile) {
    const data = await bridge('/api/dsh-ssh/hosts');
    const matches = data?.hosts?.filter(item => item.alias === profile.target.alias);
    if (!Array.isArray(data?.hosts)) throw fail('SSH 主机列表接口不兼容；请更新 SSH 插件至 0.4.21 或兼容新版', 503);
    if (!Array.isArray(matches) || matches.length !== 1) throw fail(`SSH 主机别名 ${profile.target.alias} 未配置或重复；请在 SSH 插件的主机设置中核对`, 503);
    const item = matches[0], target = profile.target;
    // Team mode uses each member's saved SSH account; fixed destination remains pinned.
    // Its actual identity is rechecked around upload/exec and authorized by SO_PEERCRED.
    const keys = team ? ['alias', 'host', 'port'] : ['alias', 'host', 'user', 'port'];
    if (keys.some(key => item[key] !== target[key]) || (team && (!/^[a-z_][a-z0-9_-]*$/.test(item.user || '') || item.user === 'root')) || !['key', 'password', 'agent'].includes(item.auth) || !Array.isArray(item.proxyJump) || item.proxyJump.length || item.proxyCommand) throw fail('SSH 身份不匹配或包含代理配置', 503);
    return JSON.stringify({ ...target, user: item.user, auth: item.auth, updatedAt: item.updatedAt ?? null });
  }
  async function exec(profile, command, responseContext) {
    const data = await bridge('/api/dsh-ssh/exec', { json: { alias: profile.target.alias, command, timeoutMs: 180000 } });
    const result = data?.result;
    if (result && result.exitCode !== 0 && !result.timedOut && !result.truncated) {
      if (result.exitCode === 1 && typeof result.stdout === 'string' && responseContext) {
        try {
          if (failureJobResponse(responseContext.action, responseContext.body, JSON.parse(result.stdout))) return result.stdout;
        } catch { /* Non-JSON failures stay private and are handled below. */ }
      }
      let responseReason;
      try { responseReason = knownReleaseRefusal(JSON.parse(result.stdout)?.error); } catch { /* Non-JSON SSH failures stay private. */ }
      const reason = responseReason || knownReleaseRefusal(result.stderr) || knownReleaseRefusal(result.stdout);
      if (reason) throw fail(reason, refusalStatus(reason));
    }
    if (!result || typeof result !== 'object' || typeof result.stdout !== 'string') throw fail('SSH 命令执行接口响应不兼容；终端连接成功不代表接口正常，请更新 SSH 插件至 0.4.21 或兼容新版', 503);
    if (result.timedOut) throw fail('SSH 远程命令执行超时；请查询状态，不要重复提交发布', 503);
    if (result.truncated) throw fail('SSH 远程命令输出被截断，无法确认发布状态；请检查 SSH 插件输出限制', 503);
    if (result.exitCode !== 0) throw fail(Number.isInteger(result.exitCode)
      ? `服务器发布入口执行失败（退出码 ${result.exitCode}）；请在 SSH 插件中检查命令执行结果`
      : 'SSH 未返回有效的命令退出码；请更新 SSH 插件至 0.4.21 或兼容新版，并查询状态，不要重复提交发布', 503);
    return result.stdout;
  }
  async function request({ profile: inputProfile, action, body, bundle, onProgress }) {
    ensure();
    const profile = validateReleaseProfile(inputProfile);
    if (!['check', 'promote', 'start', 'status', 'overview', 'restore', 'accept', 'reconcile', 'migration_report', 'migration_retry'].includes(action)) throw fail('无效发布操作');
    if (bundle) { if (action !== 'start') throw fail('仅开发启动允许源码包'); bundle = bundleInfo({ ...bundle, cleanup() {} }); }
    if (team) {
      const identity = await host(profile);
      if (projectId !== undefined) {
        const handshake = await exec(profile, `/usr/bin/python3 -I ${entryPath} '${encode({action:'overview',body:{}})}'`);
        let info; try { info = JSON.parse(handshake); } catch { throw fail('服务器部署身份响应无效', 503); }
        if (info?.error || info?.deploymentProjectId !== projectId || info?.deploymentProtocolVersion !== 1 || info?.deploymentRepository !== profile.repository || info?.deploymentBranch !== profile.branch) throw fail('服务器部署身份或协议不匹配，未上传源码或提交发布', 503);
        if (await host(profile) !== identity) throw fail('SSH 配置已变化', 503);
      }
      let remoteBundle;
      if (bundle) {
        reportReleaseProgress(onProgress, 'upload-preparing');
        const upload = '/tmp/dsh-upload-' + randomUUID();
        // Ordinary SSH identity creates its own private data directory; no sudo.
        const code = `import os\nos.umask(0o077)\nos.mkdir('${upload}',0o700)`;
        await exec(profile, `/usr/bin/python3 -I - <<'DSH_TEAM_UPLOAD'\n${code}\nDSH_TEAM_UPLOAD`);
        if (await host(profile) !== identity) throw fail('SSH 配置已变化', 503);
        reportReleaseProgress(onProgress, 'uploading', { bytes: 0, totalBytes: bundle.size });
        await bridge('/api/dsh-ssh/upload?' + new URLSearchParams({ alias: profile.target.alias, remotePath: upload + '/source.tar' }), { file: bundle.path });
        reportReleaseProgress(onProgress, 'upload-sealing', { bytes: bundle.size, totalBytes: bundle.size });
        remoteBundle = { path: upload + '/source.tar', sha256: bundle.sha256, size: bundle.size };
        if (await host(profile) !== identity) throw fail('SSH 配置已变化', 503);
        // SFTP may create 0644 independently of the earlier SSH process umask.
        const seal = `import os,stat\nfd=os.open('${upload}/source.tar',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)\ntry:\n s=os.fstat(fd)\n assert stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1\n os.fchmod(fd,0o600)\nfinally: os.close(fd)`;
        await exec(profile, `/usr/bin/python3 -I - <<'DSH_TEAM_SEAL'\n${seal}\nDSH_TEAM_SEAL`);
      }
      if (await host(profile) !== identity) throw fail('SSH 配置已变化', 503);
      // Only action/body cross the privilege boundary. Server owns profile and ACL.
      const payload = { action, body: { ...body, ...(remoteBundle ? { bundle: remoteBundle } : {}) } };
      reportReleaseProgress(onProgress, 'submitting');
      const output = await exec(profile, `/usr/bin/python3 -I ${entryPath} '${encode(payload)}'`, { action, body });
      if (Buffer.byteLength(output) > 65536) throw fail('发布响应超过限制', 503);
      try { return JSON.parse(output); } catch { throw fail('发布响应格式无效', 503); }
    }
    const bytes = injectedScript === undefined ? await readFile(new URL('./temporary-release.py', import.meta.url)) : Buffer.from(injectedScript);
    if (!bytes.length || bytes.length > 65536) throw fail('临时发布脚本必须在 64KiB 内', 503);
    const identity = await host(profile), uuid = randomUUID();
    const stage = '/var/tmp/dsh-release-' + uuid, upload = '/tmp/dsh-upload-' + uuid;
    let remoteBundle;
    if (bundle) {
      reportReleaseProgress(onProgress, 'upload-preparing');
      // User-writable upload is data only. Root never executes a script from here.
      await exec(profile, python(`import os,pwd\nu=pwd.getpwnam('${profile.target.user}')\nos.mkdir('${upload}',0o700)\nos.chown('${upload}',u.pw_uid,u.pw_gid)\nprint('UPLOAD_STAGE_OK')`));
      if (await host(profile) !== identity) throw fail('SSH 配置已变化', 503);
      reportReleaseProgress(onProgress, 'uploading', { bytes: 0, totalBytes: bundle.size });
      await bridge('/api/dsh-ssh/upload?' + new URLSearchParams({ alias: profile.target.alias, remotePath: upload + '/source.tar' }), { file: bundle.path });
      remoteBundle = { path: stage + '/archive.tar.gz', sha256: bundle.sha256, size: bundle.size };
    }
    if (await host(profile) !== identity) throw fail('SSH 配置已变化', 503);
    const payload = { profile, action, body: { ...body, ...(remoteBundle ? { bundle: remoteBundle } : {}) } };
    const code = `import os,sys,stat,base64,json,hashlib,subprocess,shutil,pwd\nassert os.geteuid()==0 and os.environ.get('SUDO_USER')=='${profile.target.user}', 'sudo identity mismatch'\nstage='${stage}'\nos.umask(0o077)\nos.mkdir(stage,0o700)\nowned=os.lstat(stage)\ndef cleanup_stage():\n try: current=os.lstat(stage)\n except FileNotFoundError: return\n assert stat.S_ISDIR(current.st_mode) and current.st_uid==0 and (current.st_dev,current.st_ino)==(owned.st_dev,owned.st_ino), 'stage identity changed'\n shutil.rmtree(stage)\nresult=None\ntry:\n script=base64.b64decode('${bytes.toString('base64')}')\n assert len(script)<=65536\n fd=os.open(stage+'/script.py',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)\n with os.fdopen(fd,'wb') as f: f.write(script)\n${remoteBundle ? ` upload='${upload}'\n u=pwd.getpwnam('${profile.target.user}')\n s=os.lstat(upload)\n assert stat.S_ISDIR(s.st_mode) and s.st_uid==u.pw_uid\n dfd=os.open(upload,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)\n try:\n  src=os.open('source.tar',os.O_RDONLY|os.O_NOFOLLOW,dir_fd=dfd)\n  with os.fdopen(src,'rb') as f:\n   s=os.fstat(f.fileno())\n   assert stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==u.pw_uid and s.st_size==${bundle.size}\n   dst=os.open(stage+'/archive.tar.gz',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)\n   h=hashlib.sha256(); n=0\n   with os.fdopen(dst,'wb') as out:\n    while True:\n     chunk=f.read(1048576)\n     if not chunk: break\n     n+=len(chunk); assert n<=${bundle.size}; h.update(chunk); out.write(chunk)\n   assert n==${bundle.size} and h.hexdigest()=='${bundle.sha256}', 'source checksum mismatch'\n  os.unlink('source.tar',dir_fd=dfd)\n finally: os.close(dfd)\n os.rmdir(upload)\n` : ''} result=subprocess.run(['/usr/bin/python3','-I',stage+'/script.py','${encode(payload)}'])\n sys.exit(result.returncode)\nfinally:\n${action === 'start' ? " # Successful start hands this private stage to the worker.\n if result is None or result.returncode!=0: cleanup_stage()" : ' cleanup_stage()'}\n`;
    reportReleaseProgress(onProgress, 'submitting');
    const output = await exec(profile, python(code));
    if (Buffer.byteLength(output) > 65536) throw fail('发布响应超过限制', 503);
    try { return JSON.parse(output); } catch { throw fail('发布响应格式无效', 503); }
  }
  return Object.freeze({ request, close() { closed = true; for (const req of requests) req.destroy(fail('发布连接已关闭', 503)); } });
}

/** Same public operations as server-release-client, but no permanent remote entry.
 * source.resolve({repository,branch}) -> {repository,branch,head};
 * source.prepare({repository,branch,head}) -> {path,sha256,size,cleanup}.
 * Injected transport is a callable(request) or {request,close}; it receives immutable profile.
 */
export function createTemporaryReleaseClient({ port, getUser, profile: inputProfile, source, transport, team = false, projectId } = {}) {
  const profile = validateReleaseProfile(inputProfile);
  const oaOnlyRequired = team && projectId === undefined && profile.repository.toLowerCase() === 'ssal-team/xian-oa' && profile.branch === 'dev';
  if (typeof getUser !== 'function') throw new TypeError('Trusted getUser required');
  if (source !== undefined && (typeof source.resolve !== 'function' || typeof source.prepare !== 'function')) throw new TypeError('Trusted source.resolve/prepare required');
  if (projectId !== undefined && (!team || typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$(?![\s\S])/.test(projectId))) throw new TypeError('Invalid controlled deployment project ID');
  const channel = transport ?? createTemporaryReleaseTransport({ port, team, projectId });
  const run = typeof channel === 'function' ? channel : channel?.request?.bind(channel);
  if (typeof run !== 'function') throw new TypeError('Trusted transport required');
  let closed = false;
  const plans = new Map();
  const ensure = () => { if (closed) throw fail('发布连接已关闭', 503); };
  async function owner(environments) {
    const user = await getUser();
    if (typeof user?.name !== 'string' || !user.name.trim() || (!team && environments.some(environment => !profile.allowedNames[environment].includes(user.name)))) throw fail('插件当前登录姓名不在发布授权名单', 403);
    ensure();
  }
  async function call(action, body, bundle, onProgress, beforeStart) {
    ensure();
    let response;
    try {
      const request = { profile, action, body: structuredClone(body), ...(bundle ? { bundle } : {}), ...(onProgress ? { onProgress } : {}) };
      if (action === 'start') beforeStart?.();
      response = await run(request);
    }
    catch (error) {
      // Only errors constructed locally may pass through. Never expose raw
      // remote stderr, credentials or arbitrary injected transport messages.
      if (localFailures.has(error)) throw error;
      const reason = knownReleaseRefusal(error?.message);
      throw fail(reason || '临时发布入口未明确响应；请查询状态，不要重复提交发布', reason ? refusalStatus(reason) : 503);
    }
    ensure();
    if (!response || ![Object.prototype, null].includes(Object.getPrototypeOf(response))) throw fail('临时发布入口拒绝或未明确响应；请查询状态', 503);
    if (response.ok === false || Object.hasOwn(response, 'error') && !failureJobResponse(action, body, response)) {
      const reason = knownReleaseRefusal(response.error);
      throw fail(reason || '临时发布入口拒绝或未明确响应；请查询状态', reason ? refusalStatus(reason) : 503);
    }
    if (projectId !== undefined && (response.deploymentProjectId !== projectId || response.deploymentProtocolVersion !== 1 || response.deploymentRepository !== profile.repository || response.deploymentBranch !== profile.branch)) throw fail('服务器部署项目身份不匹配，请核对初始化配置', 503);
    return structuredClone(response);
  }
  async function preflight(environment) {
    if (!team) return;
    const overview = await call('overview', {});
    // Validate the response, but do not confuse historical status with live work.
    // Missing/unknown activity is decided by the server's locked process check;
    // this advisory read cannot establish that pending/running workers are idle.
    if (!Array.isArray(overview.jobs) || !overview.jobs.every(job => job &&
      [Object.prototype, null].includes(Object.getPrototypeOf(job)) &&
      typeof job.jobId === 'string' && ID.test(job.jobId) &&
      ['dev', 'test'].includes(job.environment) &&
      ['pending', 'running', 'uncertain', 'delivered', 'failed', 'ready', 'accepted'].includes(job.status))) throw fail('发布任务概览格式无效；未准备源码或启动发布，请先查询状态', 503);
    const active = overview.jobs.find(job => job.environment === environment && job.activity?.state === 'active');
    if (active) throw fail(unresolvedActivityMessage(active), 409);
  }
  function remember(response, environment, expectedHead) {
    id(response.planId);
    const remote = response.remote;
    if (response.environment !== environment || !remote || remote.repository !== profile.repository || remote.branch !== profile.branch || !SHA.test(remote.head || '') || (expectedHead && remote.head !== expectedHead) || !Number.isFinite(response.expiresAt)) throw fail('服务器发布计划与检查源码不匹配', 503);
    if (['databaseMode', 'databasePreview', 'databaseForcePlan', 'databaseForcePreview'].some(key => Object.hasOwn(response, key))) throw fail('服务器发布计划包含未知数据库字段，请重新获取安全计划', 503);
    if (environment === 'dev' && oaOnlyRequired && (response.capabilities?.oaOnlyRelease !== 1 || response.deploymentMode !== 'oa-only')) throw fail('服务器尚不支持 OA 独立发布，请管理员升级受控发布入口并完成迁移；本次未上传源码或提交任务。', 503);
    plans.set(response.planId, { environment, head: remote.head, expiresAt: response.expiresAt, restore: response.operation === 'restore' });
    if (plans.size > 100) plans.delete(plans.keys().next().value);
    return response;
  }
  return Object.freeze({
    async check(input = {}) {
      object(input, []); ensure();
      if (!source) throw fail('未配置本地安全源码打包器', 503);
      await preflight('dev');
      const remote = await source.resolve({ repository: profile.repository, branch: profile.branch }); ensure();
      if (remote?.repository !== profile.repository || remote?.branch !== profile.branch || !SHA.test(remote?.head || '')) throw fail('远程分支源码身份无效', 503);
      const head = remote.head;
      return remember(await call('check', { head }), 'dev', head);
    },
    async promotion(input = {}) {
      const body = object(input, ['releaseId']); id(body.releaseId);
      ensure(); await owner(['test']);
      const response = await call('promote', body);
      return remember(response, 'test');
    },
    async restore(input = {}) {
      const body = object(input, ['environment', 'jobId']); id(body.jobId);
      if (!['dev', 'test'].includes(body.environment)) throw fail('无效恢复环境');
      ensure(); await owner([body.environment]);
      const response = await call('restore', body);
      if (response.operation !== 'restore') throw fail('服务器不支持历史恢复，请升级发布入口', 503);
      return remember(response, body.environment);
    },
    async start(input = {}, { onProgress } = {}) {
      // Only this control-flow boundary establishes that no start transport ran.
      // Progress stages (including cleanup) and remote error text are not evidence.
      let submissionAttempted = false;
      const beforeStart = () => { submissionAttempted = true; };
      try {
        reportReleaseProgress(onProgress, 'authorizing');
        const body = object(input, ['planId', 'confirmation', 'databaseRiskAccepted']); id(body.planId); ensure();
        if (body.confirmation !== true || body.databaseRiskAccepted !== true) throw fail('必须明确确认发布及数据库风险');
        // The remembered server plan determines authorization; browser cannot select it.
        const current = await getUser(); ensure();
        if (typeof current?.name !== 'string' || !current.name.trim() || (!team && !['dev', 'test'].some(environment => profile.allowedNames[environment].includes(current.name)))) throw fail('插件当前登录姓名不在发布授权名单', 403);
        const plan = plans.get(body.planId);
        if (!plan) throw fail('计划未在当前连接检查，请重新检查');
        // Reuse the just-read identity here; recheck after long source preparation.
        if (!team && !profile.allowedNames[plan.environment].includes(current.name)) throw fail('插件当前登录姓名不在发布授权名单', 403);
        if (plan.expiresAt <= Date.now() / 1000) throw fail('计划已过期，请重新检查');
        plans.delete(body.planId); // One use before source preparation/upload; never replay writes.
        reportReleaseProgress(onProgress, 'preflight');
        await preflight(plan.environment);
        let bundle;
        try {
          if (plan.environment === 'dev' && !plan.restore) {
            if (!source) throw fail('未配置本地安全源码打包器', 503);
            reportReleaseProgress(onProgress, 'source-preparing');
            bundle = await source.prepare({ repository: profile.repository, branch: profile.branch, head: plan.head }, { onProgress });
            const metadata = bundleInfo(bundle); ensure(); await owner([plan.environment]);
            reportReleaseProgress(onProgress, 'upload-preparing');
            return await call('start', body, metadata, onProgress, beforeStart);
          }
          reportReleaseProgress(onProgress, 'submitting');
          return await call('start', body, undefined, onProgress, beforeStart);
        } finally {
          if (typeof bundle?.cleanup === 'function') {
            reportReleaseProgress(onProgress, 'cleanup');
            try { await bundle.cleanup(); }
            catch { throw fail('本机源码包安全清理失败，请核对本机临时目录；如已提交发布，请查询任务状态，不要重复提交。', 503); }
          }
        }
      } catch (error) {
        if (submissionAttempted) throw error;
        // Copy only bounded/sanitized presentation fields, never raw source errors
        // (which can contain local paths, authentication diagnostics or causes).
        const local = fail(knownReleaseRefusal(error?.message) || safePreparationMessage(error), [400, 403, 409, 503, 504].includes(error?.status) ? error.status : 503);
        throw Object.assign(local, { code: 'RELEASE_NOT_SUBMITTED', submissionAttempted: false });
      }
    },
    async overview() { return call('overview', {}); },
    async status(jobId) { if (jobId !== undefined) id(jobId); return call('status', jobId === undefined ? {} : { jobId }); },
    async accept(input = {}) { const body = object(input, ['jobId', 'confirmation']); id(body.jobId); if (body.confirmation !== true) throw fail('必须明确确认业务验收'); ensure(); await owner(['dev']); return call('accept', body); },
    async reconcile(input = {}) { const body = object(input, ['jobId']); id(body.jobId); return call('reconcile', body); },
    async migrationReport(input = {}) {
      const body = object(input, ['jobId', 'offset', 'limit']); id(body.jobId);
      if (body.offset !== undefined && (!Number.isSafeInteger(body.offset) || body.offset < 0) || body.limit !== undefined && (!Number.isSafeInteger(body.limit) || body.limit < 1 || body.limit > 50)) throw fail('迁移清单分页无效');
      await owner(['test']); return call('migration_report', body);
    },
    async migrationRetry(input = {}) {
      const body = object(input, ['jobId', 'confirmation', 'corrections']); id(body.jobId);
      if (body.confirmation !== true || !Array.isArray(body.corrections) || body.corrections.length > 100 || Buffer.byteLength(JSON.stringify(body)) > 12000) throw fail('补导须确认并提供有限条修正数据');
      await owner(['test']); return call('migration_retry', body);
    },
    close() { closed = true; plans.clear(); channel.close?.(); },
  });
}
