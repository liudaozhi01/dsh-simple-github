import {errorFeedback,pushFailureMessage} from './error-feedback.js?v=0.15.43';
import {schemaReviewMessage} from './schema-review-message.js?v=0.15.43';
export function renderSchemaRefusal(text,make,disclose){
 const marker='数据库结构差异需要人工审查，未执行 SQL、未删除数据。';
 const start=typeof text==='string'?text.indexOf(marker):-1;
 const safe=start>=0?schemaReviewMessage(text.slice(start)):undefined;
 if(!safe)return;
 const lines=safe.split('\n'),items=lines.slice(1,-1),box=make('div');
 box.append(make('p','发布未启动：数据库结构无法安全同步。','sg-warning'),make('p','未执行 SQL，未修改或删除数据。','sg-muted'));
 const details=disclose('schema-refusal-reasons');details.append(make('summary','查看具体原因（'+items.length+' 项）'));
 const list=make('ul');for(const item of items)list.append(make('li',item));details.append(list);box.append(details);return box;
}
const BASE='/simple-github/api';
const createElement=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
export function mount(root,options={}){
 // Errors stay in the panel; never send them to an AI session.
 const makeElement=createElement;
 function showError(node,text){
  const feedback=errorFeedback(text);node.textContent=feedback.message;
  const details=makeElement('details'),summary=makeElement('summary','错误详情'),pre=makeElement('pre',feedback.code+'\n'+feedback.detail);
  details.append(summary,pre);node.append(details);
 }
 function el(tag,text,cls){const n=makeElement(cls==='sg-error'&&tag==='p'?'div':tag,cls==='sg-error'?undefined:text,cls);if(cls==='sg-error'&&text!==undefined)showError(n,text);return n;}
 const link=el('link');link.rel='stylesheet';link.href='/simple-github/panel.css?v=0.15.33';
 const app=el('main',undefined,'sg-app');root.replaceChildren(link,app);
 let sourceHistory=null,sourcePreview=null,sourceResult=null,sourcePreviewAnchor=null,focusSourcePreview=false;
 async function loadSourceHistory(page=1){sourcePreview=null;sourceResult=null;const result=await api('/source-history',{directory:state.repo.directory,page,...(page>1?{remoteHead:sourceHistory.remoteHead}:{})});if(disposed)return;sourceHistory=result;disclosureState.set('source-history-list',true);}
 let state={user:null,csrfToken:null,directory:'',repo:null,busy:false,pushing:false,pushResult:null,pulling:false,pullResult:null,login:null,clone:null,tab:'code',diff:null},disposed=false,timer,cloneTimer,loginGeneration=0;
 const errors=el('div',undefined,'sg-notice');errors.setAttribute('role','status');
 function displayText(value){return String(value).replace(/https:\/\/github\.com\/[^\s'"<>]+/gi,'[团队仓库]');}
  function message(text,bad=false){errors.replaceChildren();if(bad)showError(errors,displayText(text));else errors.textContent=displayText(text);errors.className='sg-notice '+(bad?'sg-error':'sg-success');}
 let requestProgress=null;
 const progressLabels={'/source-history':'读取源码历史','/source-restore-preview':'核对源码恢复范围','/source-restore':'恢复远程及本地源码','/push':'提交与推送','/sync-dev':'拉取与隔离合并','/clone':'提交克隆任务','/update-install':'下载校验更新包','/update-check':'检查更新','/inspect':'读取项目','/diff':'读取差异','/switch-dev':'切换协作分支','/docker-plan':'核对发布计划','/docker-promote':'核对晋级计划','/docker-restore':'核对恢复计划','/docker-start':'提交发布任务'};
 function progressNode(label,percent,note){const box=el('div',undefined,'sg-operation-progress');box.setAttribute('role','status');box.setAttribute('aria-live','polite');box.append(el('p',label+(percent==null?' · 进行中':' · '+percent+'%')));const bar=el('progress');bar.max=100;if(percent!=null)bar.value=percent;bar.style.width='100%';bar.setAttribute('aria-label',label+'阶段进度');box.append(bar);if(note)box.append(el('p',note,'sg-muted'));return box;}
 async function api(path,body){
  const tracked=state.busy&&progressLabels[path];const record=tracked?{label:progressLabels[path],percent:null}:null;
  if(record){requestProgress=record;render();}
  try{const r=await fetch(BASE+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-Simple-Git-Token':state.csrfToken||''},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(path==='/docker-progress'?3000:path==='/sync-dev'?600000:180000)});
   const data=await r.json();if(!r.ok||(data.ok===false&&!(path==='/source-restore'&&data.needsAction)))throw Object.assign(new Error(data.error||'请求失败 HTTP '+r.status),{code:data.code,status:r.status,...(data.code==='RELEASE_NOT_SUBMITTED'&&data.submissionAttempted===false?{submissionAttempted:false}:{})});
   return data;
  }catch(error){if(path==='/sync-dev'&&['TimeoutError','AbortError','TypeError'].includes(error.name))throw new Error('同步连接中断，后台可能还在运行。先核对分支、文件和 Git 任务，不要再次拉取或修改仓库。详情：'+error.message);throw error;
  }finally{if(record&&requestProgress===record)requestProgress=null;if(record&&!disposed)render();}
 }
 function button(label,action,primary=false){const n=el('button',label,primary?'sg-primary':'');n.type='button';n.disabled=state.busy||state.clone?.state==='running';n.onclick=()=>run(action);return n;}
 const projectStorageKey='simple-github:last-project:v1';
 function savedProject(){try{const value=globalThis.localStorage?.getItem(projectStorageKey);return typeof value==='string'&&value.length<=32768&&!/[\0\r\n]/.test(value)?value:'';}catch{return '';}}
 function rememberProject(directory){try{globalThis.localStorage?.setItem(projectStorageKey,directory);}catch{/* Storage can be unavailable; opening a project must still work. */}}
 const drafts=new Map();
  const disclosureState=new Map();
  function disclosure(key){const node=el('details');node.sgDisclosureKey=key;node.open=disclosureState.get(key)||false;node.ontoggle=()=>{if(app.contains(node))disclosureState.set(key,node.open);};return node;}
 function input(placeholder,value,key=placeholder){const n=el('input');n.placeholder=placeholder;n.sgDraftKey=key;n.value=value===undefined?(drafts.get(key)||''):value;n.disabled=state.busy||state.clone?.state==='running';n.oninput=()=>drafts.set(key,n.value);return n;}
 async function pickDirectory(field,autoOpen=false){const result=await api('/choose-directory',{});if(disposed||result.cancelled)return;drafts.set(field.sgDraftKey,result.directory);if(autoOpen)await openProject(result.directory);else message('保存目录已选定。');}
  async function openProject(directory){state.directory=directory.trim();resetProject();await inspect();message('项目已打开。');}
 function resetProject(){sourceHistory=null;sourcePreview=null;sourceResult=null;dockerPreview=null;remotePlan=null;drafts.delete('remote-db-risk');noticeStatus='';notified.clear();message('');state.pushResult=null;state.pullResult=null;state.repo=null;state.diff=null;drafts.clear();}
 let activeView='project';
 const collaborationBranch=()=>state.project?.branch||'dev';
   const oaAvailable=()=>state.oaDeploymentAvailable!==false;
  const viewNames={project:'项目',code:'代码同步',remote:'远程部署',recovery:'版本恢复',settings:'设置'};
  let settingsGrid;
  function section(title,view='project'){const n=el('section',undefined,'sg-section');n.append(el('h3',title));n.hidden=view!==activeView;n.setAttribute('data-view',view);(view==='settings'&&title!=='仓库配置'?settingsGrid:app).append(n);return n;}
  function grid(...nodes){const n=el('div',undefined,'sg-grid');n.append(...nodes);return n;}
  function card(title,...nodes){const n=el('div',undefined,'sg-card');n.append(el('h4',title,'sg-card-head'),...nodes);return n;}
  function fact(label,value){const n=el('span',undefined,'sg-fact');n.append(el('span',label,'sg-fact-label'),value&&typeof value==='object'?value:el('span',String(value??'—'),'sg-fact-value'));return n;}
  function field(label,control){const n=el('label',undefined,'sg-field');n.append(el('span',label),control);return n;}
 function renderHeader(){
  const status=el('div',undefined,'sg-context');status.append(el('strong',state.directory?state.directory.replace(/\\/g,'/').split('/').filter(Boolean).at(-1):'尚未选择项目'),el('span',state.repo?.branch||'未打开','sg-branch'),el('span',state.user?.name||state.user?.login||'未登录','sg-account'));if(state.directory)status.title=state.directory;
  const nav=el('nav',undefined,'sg-nav');nav.setAttribute('aria-label','协作功能');for(const [view,label] of Object.entries(viewNames)){if((view==='remote'&&!oaAvailable())||(view==='recovery'&&state.user?.name!=='刘道志'))continue;const tab=el('button',label,view===activeView?'sg-nav-active':'');tab.type='button';tab.sgFocusKey='nav-'+view;tab.setAttribute('aria-current',view===activeView?'page':'false');tab.onclick=()=>{activeView=view;clearTimeout(remoteTimer);render();if(['remote','recovery'].includes(view)&&oaAvailable()&&remoteLoaded)void refreshRemote();};nav.append(tab);}nav.style.setProperty?.('--sg-tabs',String(nav.children.length));
  if(state.busy)status.append(el('span','处理中','sg-badge'));const chrome=el('div',undefined,'sg-chrome');chrome.append(status,nav);app.append(chrome);if(errors.textContent)app.append(errors);if(requestProgress&&activeView!=='remote'&&state.clone?.state!=='running')app.append(progressNode(requestProgress.label,requestProgress.percent,requestProgress.note));
  if(activeView==='code'&&!state.repo){const empty=el('div',undefined,'sg-empty');empty.append(el('h3','先打开一个项目'),el('p','打开本地仓库，或克隆团队仓库。','sg-muted'));const open=el('button','选择项目','sg-primary');open.onclick=()=>{activeView='project';render();};empty.append(open);app.append(empty);}
 }
  const focusSelector='button,a[href],summary,input,textarea,select';
  const focusableNodes=()=>[...(app.querySelectorAll?.(focusSelector)||[])].filter(n=>!n.closest?.('[hidden]'));
  const focusIdentity=n=>JSON.stringify([n.tagName,n.sgDraftKey||n.sgFocusKey||n.parentElement?.sgDisclosureKey||n.textContent,n.closest?.('[data-view]')?.getAttribute('data-view')||'']);
  function row(...nodes){const n=el('div',undefined,'sg-row');n.append(...nodes);return n;}
 function external(label,url){const n=el('a',label);try{const u=new URL(url);if(u.protocol==='https:'&&u.hostname==='github.com'){n.href=u.href;n.target='_blank';n.rel='noopener noreferrer';}}catch{}return n;}
 async function run(action){if(state.busy||state.clone?.state==='running'||disposed)return;state.busy=true;requestProgress=null;message('');render();try{await action();}catch(e){message(e.message,true);}finally{state.busy=false;requestProgress=null;if(!disposed){render();if(focusSourcePreview){focusSourcePreview=false;sourcePreviewAnchor?.scrollIntoView?.({block:'start'});sourcePreviewAnchor?.focus?.({preventScroll:true});}}}}
 let configuration=null;
 function renderGithubAdministration(){
  if(!state.githubAdministrator){configuration=null;return;}
  const box=section('仓库配置','settings');

  box.append(button('读取包内配置',async()=>{configuration=await api('/github-config-read',{});for(const key of ['repository','branch','updateRepository','cloneMode','cloneBranch'])drafts.set('admin-'+key,configuration.config[key]??(key==='cloneMode'?'single':key==='cloneBranch'?configuration.config.branch:''));}));
  if(!configuration)return;
  const fields={};for(const [key,label] of [['repository','项目 GitHub 仓库地址'],['branch','协作分支'],['updateRepository','插件更新 GitHub 仓库地址']]){const field=input(label,undefined,'admin-'+key);field.setAttribute('aria-label',label);fields[key]=field;}
  const mode=el('select');mode.sgDraftKey='admin-cloneMode';mode.setAttribute('aria-label','克隆范围');for(const [value,label] of [['single','仅指定分支'],['all','全部远程分支']]){const option=el('option',label);option.value=value;mode.append(option);}mode.value=drafts.get('admin-cloneMode')||'single';mode.disabled=state.busy||state.clone?.state==='running';mode.onchange=()=>drafts.set('admin-cloneMode',mode.value);fields.cloneMode=mode;
  const cloneBranch=input('单分支克隆时检出的分支',undefined,'admin-cloneBranch');cloneBranch.setAttribute('aria-label','克隆分支');fields.cloneBranch=cloneBranch;box.append(grid(card('仓库与分支',field('项目仓库',fields.repository),field('协作分支',fields.branch),field('更新来源',fields.updateRepository)),card('克隆',field('克隆范围',mode),field('克隆分支（仅单分支模式）',cloneBranch))));
  box.append(button('保存包内配置',async()=>{if(!confirm('保存包内配置？\n重载后生效。分发时请用此目录重新打包；不会自动上传。'))return;const config=Object.fromEntries(Object.entries(fields).map(([key,field])=>[key,field.value.trim()]));configuration=await api('/github-config-save',{config,revision:configuration.revision,confirmed:true});message(configuration.message);},true));
  if(configuration.reloadRequired)box.append(el('p','已保存的配置将在重载后生效。','sg-warning'));
 }
  let update=null,updatePhase='',updateResult=null;
  const remindedVersions=new Set();
  async function remindUpdate(candidate){
   if(disposed||!candidate?.available||!candidate.version||remindedVersions.has(candidate.version))return;
   remindedVersions.add(candidate.version);
   if(confirm(updateConfirmation(candidate))){activeView='settings';await installUpdate(candidate);}
  }
  const reconciliation=options.autoInstaller?.reconcile().then(record=>{if(record&&!disposed){updateResult={text:record.message,failed:record.state==='unknown'};render();}}).catch(()=>{});
   function updateConfirmation(candidate){return `安装插件更新：${candidate.currentVersion||'当前版本'} → ${candidate.version}？\n只安装你信任的更新。请先结束运行中的会话任务和插件操作。\n更新可能重载面板，或需要手动重启 DSH。`;}
   async function checkUpdate(){
   update=null;updateResult=null;updatePhase='checking';render();
   try{const result=await api('/update-check',{});if(disposed)return;update=result;updateResult={text:result.available?'发现新版本。':'已是最新版本。',failed:false};}
   catch(error){update=null;updateResult={text:'更新检查失败：'+error.message,failed:true};}
   finally{updatePhase='';}
   if(!disposed){render();await remindUpdate(update);}
  }
  async function installUpdate(confirmedCandidate){
   if(updatePhase==='installing')return;
   const candidate=update;if(!candidate?.available||!candidate.checkId)return;
   if(confirmedCandidate!==candidate&&!confirm(updateConfirmation(candidate))){updateResult={text:'已取消更新。',failed:false};return;}
   updatePhase='installing';updateResult=null;render();
   try{const result=await api('/update-install',{checkId:candidate.checkId,confirmed:true});if(disposed)return;
    update=null;
    if(result.manualInstallPath&&options.autoInstaller){
     const installed=await options.autoInstaller.install({manualInstallPath:result.manualInstallPath,version:candidate.version});
     updateResult={text:installed.message,failed:false};return;
    }
    const manual=Boolean(result.manualInstallPath),failed=!manual&&result.installed===false;
    updateResult={text:(manual?'已下载更新包，尚未安装。':failed?(result.message||'更新未安装。'):(result.message||'更新请求已完成。'))+(result.restartRequired?' 请手动重启 DSH。':''),failed,manualInstallPath:result.manualInstallPath};
   }catch(error){update=null;updateResult={text:'更新未确认完成：'+error.message+'。请在插件管理中核对版本，再决定是否重试。',failed:true};}
   finally{updatePhase='';}
  }
  function renderUpdate(){
   const box=section('插件更新','settings');

   box.append(row(button(updatePhase==='checking'?'正在检查更新…':'检查插件更新',checkUpdate),...((update?.available&&update.checkId)?[button(updatePhase==='installing'?'正在下载校验…':'更新插件（自动安装）',installUpdate)]:[])));
   if(update){const notes=disclosure('update-notes');notes.append(el('summary','更新说明'),el('pre',update.notes||'暂无更新说明'));box.append(row(fact('当前版本',update.currentVersion||'—'),fact('最新版本',update.version||'—')),notes);}
   if(updatePhase)loading(box,updatePhase==='checking'?'正在检查更新…':'正在下载并校验更新包…');
   if(updateResult){box.append(el('p',updateResult.text,updateResult.failed?'sg-error':'sg-success'));if(updateResult.manualInstallPath)box.append(el('p','安装包（在 DSH 插件管理中打开）：'+updateResult.manualInstallPath));}
  }
  let noticeStatus='';
 const notified=new Set();
  const unmerged=change=>['DD','AU','UD','UA','DU','AA','UU'].includes(change.status.trim());
 const conflicted=repo=>repo?.changes?.some(c=>['DD','AU','UD','UA','DU','AA','UU'].includes(c.status.trim()));
 async function notifyConflict(report,sessionId){
  if(!report.conflictId)return;
  state.diff=null;
  if(!sessionId||options.getSessionId?.()!==sessionId){noticeStatus='发现冲突。未通知会话：请在对应的项目会话打开面板。';return;}
  const directory=state.directory,key=JSON.stringify([sessionId,directory,report.conflictId]);if(notified.has(key))return;
  try{const result=await api('/notify-conflict',{sessionId,directory,conflictId:report.conflictId});if(disposed||options.getSessionId?.()!==sessionId)return;
   if(result.notified||result.duplicate){notified.add(key);noticeStatus='发现冲突，已通知当前会话。未改动项目文件，也未推送。';}
   else noticeStatus='冲突状态已改变，请刷新改动。';
  }catch(error){noticeStatus='检测到冲突，会话通知未送达：'+error.message;}
 }
 async function inspect(){if(!state.directory.trim())throw new Error('请先填写项目文件夹的绝对路径。');state.repo=await api('/inspect',{directory:state.directory});state.directory=state.repo.directory;rememberProject(state.directory);state.diff=null;}

  async function refreshStatus(generation){const s=await api('/status');if(disposed||(typeof generation==='number'&&generation!==loginGeneration))return;Object.assign(state,{user:s.user,csrfToken:s.csrfToken,ghAvailable:s.ghAvailable,platformInfo:s.environment,project:s.project,githubAdministrator:s.githubAdministrator===true,oaDeploymentAvailable:s.oaDeploymentAvailable!==false});}
 async function pollClone(id){
  try{const result=await api('/clone-status',{id});if(disposed)return;state.clone=result;
   if(result.state==='success'){state.directory=result.directory;resetProject();await inspect();if(disposed)return;message('克隆完成，项目已打开。');render();return;}
   if(result.state==='error'){message(result.error+'（可能留下未完成目录，请检查后再重试；不会自动删除。）',true);render();return;}
   render();cloneTimer=setTimeout(()=>pollClone(id),800);
  }catch(e){if(disposed)return;message('暂时无法读取克隆状态，正在重试：'+e.message,true);cloneTimer=setTimeout(()=>pollClone(id),2000);}
 }
 async function pollLogin(id,generation){
  try{const s=await api('/login?id='+encodeURIComponent(id));if(disposed||generation!==loginGeneration)return;const changed=JSON.stringify(state.login)!==JSON.stringify(s);state.login=s;if(s.state==='success'){await refreshStatus(generation);if(disposed||generation!==loginGeneration)return;state.login=null;message('已登录 GitHub。');render();return;}if(s.state==='error'){message(s.error||'登录失败，请重试。',true);render();return;}if(changed&&!state.busy)render();timer=setTimeout(()=>pollLogin(id,generation),2000);}catch(e){if(!disposed&&generation===loginGeneration){message('暂时无法读取授权状态，正在重试：'+e.message,true);timer=setTimeout(()=>pollLogin(id,generation),4000);}}
 }
 function render(){
  if(disposed)return;if(activeView==='recovery'&&state.user?.name!=='刘道志')activeView='project';if(activeView==='remote'&&!oaAvailable())activeView='project';const focused=app.contains(document.activeElement)?document.activeElement:null;const keyboardNodes=focused?focusableNodes():[],focusKey=focused?focusIdentity(focused):null,focusIndex=focused?keyboardNodes.filter(n=>focusIdentity(n)===focusKey).indexOf(focused):-1,selection=focused&&typeof focused.selectionStart==='number'?[focused.selectionStart,focused.selectionEnd]:null;for(const node of app.querySelectorAll?.('details')||[]){if(node.sgDisclosureKey)disclosureState.set(node.sgDisclosureKey,node.open);}app.replaceChildren();renderHeader();settingsGrid=grid();settingsGrid.className+=' sg-settings-grid';settingsGrid.hidden=activeView!=='settings';app.append(settingsGrid);
  const host=state.platformInfo,isWindows=host?.isWindows===true,isMac=host?.platform==='darwin';
  const account=section('GitHub 账号','settings');
  account.append(row(fact('运行系统',host?.label||'未检测')));
  if(state.user){account.append(row(el('strong','已登录：'+(state.user.name?state.user.name+'（@'+state.user.login+'）':state.user.login)),button('刷新',refreshStatus),button('退出登录',async()=>{if(!confirm('退出本机 GitHub CLI？\n其他使用 gh 的工具也会退出此账号。'))return;++loginGeneration;clearTimeout(timer);await api('/logout',{});await refreshStatus();message('已退出登录。');})));}
  else{
   account.append(el('p','通过 GitHub 网页登录。'));
   if(state.ghAvailable===false){const install=isWindows?'请在 PowerShell 或终端运行 winget install --id GitHub.cli --exact。':isMac?'请在终端运行 brew install gh。':'请安装适合 DSH 宿主系统的官方 GitHub CLI（gh）。';account.append(el('p','未找到 GitHub CLI。'+install+'安装后重启 DSH。','sg-error'));}
   account.append(row(button(state.login?.state==='pending'?'继续登录 / 显示验证码':'登录 GitHub',async()=>{clearTimeout(timer);const generation=++loginGeneration;const s=await api('/login',{});state.login={state:'pending'};message(s.resumed?'已恢复上次授权，请使用下方验证码继续。':'正在获取 GitHub 登录验证码…');void pollLogin(s.loginId,generation);},true),button('检查登录状态',refreshStatus)));
   if(state.login?.state==='pending'){
    account.append(el('p','在 GitHub 网页输入验证码。不要分享验证码。'));
    account.append(el('code',state.login.code||'正在获取验证码…','sg-code'));
    if(!state.login.code){const help=disclosure('login-help');help.append(el('summary','没有收到验证码？'),el('p','在运行 DSH 的电脑上执行以下命令，登录后检查状态。不要分享验证码或令牌。','sg-muted'),el('pre','gh auth login --hostname github.com --git-protocol https --web'));account.append(help);}
     if(state.login.url)account.append(external('打开 GitHub 授权页面 ↗',state.login.url));
   }
  }
   const project=section('项目目录','project');
  const pathExample=isWindows?'C:\\Users\\你的名字\\Projects\\XiAN-OA':isMac?'/Users/你的名字/Projects/XiAN-OA':'/home/你的名字/Projects/XiAN-OA';
  const dir=input(pathExample,drafts.get('project-directory')??state.directory,'project-directory');
  dir.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();void run(()=>openProject(dir.value));}};
   const opened=card('打开本地项目',field('项目目录',dir),row(button('选择目录',()=>pickDirectory(dir,true),true),button('打开',()=>openProject(dir.value))));
   const clone=card('克隆团队仓库',row(fact('检出分支',state.project?.cloneMode==='all'?collaborationBranch():state.project?.cloneBranch||collaborationBranch()),fact('克隆范围',state.project?.cloneMode==='all'?'全部远程分支':'单分支')));const details=disclosure('clone-form');details.append(el('summary','选择保存位置'));
  const parent=input('保存到哪个已有文件夹（绝对路径），例如 '+(isWindows?'C:\\Users\\你的名字\\Projects':isMac?'/Users/你的名字/Projects':'/home/你的名字/Projects'),undefined,'clone-parent');
  details.append(field('保存目录',parent),row(button('选择目录',()=>pickDirectory(parent))),button('克隆并打开',async()=>{if(!confirm('克隆团队仓库？\n保存位置：'+parent.value))return;const result=await api('/clone',{parentDirectory:parent.value.trim()});state.clone={...result,phase:'正在连接 GitHub…',percent:null,log:''};void pollClone(result.id);},true));clone.append(details);project.append(grid(opened,clone));
  if(state.clone){const c=state.clone,done=c.state==='success';const progressBox=card(c.state==='running'?'正在克隆':done?'克隆完成':'克隆失败');progressBox.className+=' sg-task';progressBox.setAttribute('aria-live','polite');
    if(done)progressBox.append(el('p','保存位置：'+c.directory));else progressBox.append(el('p',displayText(c.phase||'正在连接 GitHub…')));
    if(!done){const bar=el('progress');bar.max=100;bar.style.width='100%';if(c.percent!=null)bar.value=c.percent;
    progressBox.append(bar,el('p',c.state==='error'?'克隆未完成，请查看错误信息':c.percent==null?'等待服务器返回进度…':'当前阶段：'+c.percent+'%（各阶段独立计数）','sg-muted'));}
    if(!done&&c.log){const logs=disclosure('clone-logs');logs.append(el('summary','查看克隆日志'));const pre=el('pre',displayText(c.log).replace(/\r\n?/g,'\n'));pre.style.whiteSpace='pre-wrap';pre.style.overflowWrap='anywhere';pre.style.maxHeight='240px';logs.append(pre);progressBox.append(logs);}project.append(progressBox);}
   if(state.repo){
   const repo=state.repo;opened.append(row(fact('当前分支',repo.branch)));
    renderCode(repo);
  }
   renderRemoteDeploy();
   if(activeView==='recovery'&&!state.repo){const source=section('历史源码恢复','recovery');source.append(card('先打开本地项目',row(button('选择项目',async()=>{activeView='project';}))));}
   renderUpdate();
  renderGithubAdministration();
   app.setAttribute('aria-busy',String(state.busy));if(focusKey&&focusIndex>=0){const target=focusableNodes().filter(n=>focusIdentity(n)===focusKey)[focusIndex];if(target&&!target.disabled){target.focus?.({preventScroll:true});if(selection)target.setSelectionRange?.(...selection);}}
 }
  let remotePlan=null,dockerPreview=null,dockerJob=null,remoteTimer,remoteLoading=false,remoteLoaded=false,remoteFailures=0,remoteHistory=[],remoteReleaseId=null,remotePhase='',remoteProblem='',remoteSubmissionError='',remoteUncertain=false,remotePriorJob=null,remoteSubmittedAt=0;
  let preparation=null,preparationTimer,preparationEpoch=0,preparationStarted=0,preparationPolling=false,preparationUnavailable=false,preparationRecovered=false;
   const preparationNames={preflight:'服务器发布前检查','source-preparing':'准备远程源码','source-resolving':'核对远程版本','source-downloading':'从 GitHub 下载源码','source-hashing':'校验源码完整性','upload-preparing':'准备上传连接',uploading:'上传源码到服务器','upload-sealing':'校验上传文件',submitting:'提交服务器任务',cleanup:'清理本地临时源码'};
   const seconds=ms=>(Math.max(0,Number(ms)||0)/1000).toFixed(1)+' 秒';
   function beginPreparation(){preparationRecovered=false;clearTimeout(preparationTimer);preparation=null;preparationUnavailable=false;preparationPolling=true;preparationStarted=Date.now();const epoch=++preparationEpoch;
    async function poll(){if(disposed||!preparationPolling||epoch!==preparationEpoch)return;
     try{const result=await api('/docker-progress');if(disposed||epoch!==preparationEpoch||!preparationPolling)return;const p=result.progress;if(p&&p.startedAt>=preparationStarted-2000&&['running','completed','failed'].includes(p.state)){preparation=p;preparationUnavailable=false;}}
     catch{if(epoch===preparationEpoch)preparationUnavailable=true;}
     finally{if(!disposed&&preparationPolling&&epoch===preparationEpoch){render();preparationTimer=setTimeout(()=>void poll(),1000);}}
    }preparationTimer=setTimeout(()=>void poll(),300);
   }
   function endPreparation(){preparationPolling=false;++preparationEpoch;clearTimeout(preparationTimer);if(preparation)preparation={...preparation,elapsedMs:Date.now()-preparationStarted};}
   async function submitRemoteStart(body){beginPreparation();try{return await api('/docker-start',body);}finally{endPreparation();const epoch=preparationEpoch;void (async()=>{try{const r=await fetch(BASE+'/docker-progress',{signal:AbortSignal.timeout(3000)});if(!r.ok)return;const data=await r.json(),p=data.progress;if(!disposed&&epoch===preparationEpoch&&p?.startedAt>=preparationStarted-2000&&['completed','failed'].includes(p.state)){preparation=p;render();}}catch{/* Read-only timing is optional and never changes the submission result. */}})();}}
   // Task status is history, not proof of a live worker. The server rechecks
   // unknown/pending workers under its operation lock before allowing a start.
   const notSubmitted=value=>value?.code==='RELEASE_NOT_SUBMITTED'&&value.submissionAttempted===false;
    const remoteActive=job=>job?.activity?.state==='active';
   const remotePending=job=>remoteActive(job)||['pending','running','building','uploading','deploying','checking'].includes(job?.status);
  let priorDeploymentIds=new Set(),acceptedJobId=null;
   const ownPending=()=>!!acceptedJobId&&dockerJob?.jobId===acceptedJobId&&remotePending(dockerJob)&&!dockerJob.activity;
   const inFlight=()=>Boolean(remotePhase||remoteActive(dockerJob)||remoteHistory.some(remoteActive)||ownPending()||remoteUncertain);
  const clearPreviousDeployment=()=>{priorDeploymentIds=new Set(remoteHistory.map(job=>job.jobId));if(dockerJob?.jobId)priorDeploymentIds.add(dockerJob.jobId);remoteSubmissionError='';remoteProblem='';};
  const migrationViews=new Map();
  const migrationSummary=job=>job?.database?.migration||(job?.database?.migrationId?job.database:null);
  const migrationUnsafe=value=>['maintenance','needs-review','uncertain','running'].includes(value);
  // Historical release failures do not block; unfinished database maintenance
  // and recovery remain environment safety conditions that block test writes.
  const databaseBlocked=job=>job?.maintenance===true||(job?.maintenance!==false&&(['db-maintenance','db-restoring','db-restore-failed','db-review-required'].includes(job?.stage)||['maintenance','restoring','restore-failed'].includes(job?.database?.status)))||migrationUnsafe(job?.database?.retryStatus)||migrationUnsafe(migrationSummary(job)?.retryStatus)||migrationUnsafe(migrationSummary(job)?.status)||migrationViews.get(job?.jobId)?.uncertain===true;
   const preDdlFailure=job=>job?.status==='failed'&&['db-maintenance','db-backup','db-backup-verify','db-backup-cleanup'].includes(job?.stage)&&!job?.database?.status&&!job?.database?.migration&&!job?.database?.retryStatus;
   const unresolvedDevMcp=()=>{const jobs=[dockerJob,...remoteHistory].filter(job=>job?.environment==='dev').sort((a,b)=>(b.createdAt||0)-(a.createdAt||0));return jobs[0]?.status==='uncertain'&&Boolean(jobs[0]?.mcp);};
    const remoteBlocked=(environment='test',newPublish=false)=>environment==='dev'?(newPublish&&unresolvedDevMcp()):environment==='test'&&[dockerJob,...remoteHistory].some(job=>job?.environment==='test'&&databaseBlocked(job)&&!(newPublish&&preDdlFailure(job)));
    const stageNames={'db-review-required':'原库变更待核对（未备份）','db-preflight':'数据库发布前检查','db-maintenance':'进入数据库维护','db-backup':'备份 test 数据库','db-backup-verify':'校验数据库备份','db-backup-cleanup':'清理过期数据库备份','db-migrating':'同步数据库结构','db-restoring':'恢复 test 数据库','db-restored':'数据库已恢复（发布失败）','db-restore-failed':'数据库恢复失败（维护中，禁止重试）','mcp-preflight':'检查 MCP 配套发布','mcp-preparing':'核对 MCP 配套产物','mcp-applying':'更新 MCP 服务','mcp-health':'核验 MCP 运行版本',preparing:'准备源码',uploading:'上传源码',pending:'等待服务器',building:'服务器编译',applying:'更新服务',deploying:'更新服务',checking:'健康检查',health:'健康检查','awaiting-acceptance':'部署成功',accepted:'业务验收已登记',failed:'部署失败',uncertain:'结果待核对',ready:'部署成功'};
   const oaOnly=job=>job?.environment==='dev'&&job.deploymentMode==='oa-only';
   const hasOaImages=job=>['api','web'].every(key=>/^sha256:[a-f0-9]{64}$/.test(job?.images?.[key]||''));
   const mcpPairMatches=job=>Boolean(job?.mcp?.deploymentMode==='compose'&&job.mcp.status==='verified'&&job.mcp.head===job.head&&/^sha256:[a-f0-9]{64}$/.test(job.mcp.imageId||'')&&/^[a-f0-9]{64}$/.test(job.mcp.bundleSha256||'')&&job.images?.mcp===job.mcp.imageId);
   function jobLabel(job){if(job?.environment==='dev'&&job.status==='delivered'){if(oaOnly(job))return 'OA 部署成功';if(job.mcp&&!mcpPairMatches(job))return '旧版记录／MCP 配套待核对';if(!job.mcp)return '仅系统（旧记录）';}if(job?.stage==='db-review-required')return stageNames[job.stage];if(['pending','running','uncertain'].includes(job?.status)){if(job.activity?.state==='interrupted')return '上次发布已中断，待核对';if(job.activity?.state==='active')return (job.actor||'其他成员')+'正在发布 · '+(stageNames[job.stage]||'服务器执行');return job.status==='uncertain'?'发布结果待核对':'服务器记录：'+(stageNames[job.stage]|| (job.status==='pending'?'等待服务器':'执行中'));}if(job?.accepted||job?.status==='delivered')return '部署成功';if(job?.status==='failed')return '部署失败 · '+(stageNames[job.stage]||job.stage||'服务器执行');if(job?.status==='uncertain')return '结果待核对';return stageNames[job?.stage]||({delivered:'部署成功',accepted:'业务验收已登记',failed:'部署失败',uncertain:'结果待核对',running:'服务器执行中',pending:'等待服务器'}[job?.status])||'等待状态';}
  function rememberRemote(job){if(!job?.jobId)return;dockerJob=job;remoteHistory=[job,...remoteHistory.filter(x=>x.jobId!==job.jobId)].slice(0,20);}
  function scheduleRemote(){clearTimeout(remoteTimer);if(!disposed&&['remote','recovery'].includes(activeView)&&(remotePending(dockerJob)||remoteHistory.some(remotePending)||remoteUncertain||remoteFailures>0)&&remoteFailures<5)remoteTimer=setTimeout(()=>void refreshRemote(),3000);}
  async function recoverPreparation(){
    if(disposed||!oaAvailable())return false;
    try{const {progress:p}=await api('/docker-progress');if(disposed||!p||p.state==='idle')return false;
     if(p.state==='running'){
      if(!preparationRecovered){remoteSubmittedAt=Math.floor(p.startedAt/1000);remotePriorJob=dockerJob?.jobId||null;}
      preparation=p;preparationStarted=p.startedAt;preparationRecovered=true;preparationPolling=true;preparationUnavailable=false;
      remoteUncertain=false;remoteSubmissionError='';remoteProblem='';remotePhase='已恢复上一次发布准备';
      clearTimeout(preparationTimer);preparationTimer=setTimeout(()=>void recoverPreparation().then(()=>{if(!disposed){render();scheduleRemote();}}),1000);return true;
     }
     if(preparationRecovered||(!preparation&&!remotePhase&&(p.jobId||p.state==='failed'))){
      remoteSubmittedAt=Math.floor(p.startedAt/1000);remotePriorJob=dockerJob?.jobId||null;
      preparation=p;preparationStarted=p.startedAt;endPreparation();remotePhase='';preparationRecovered=false;
      if(p.jobId){try{const job=await api('/docker-status',{jobId:p.jobId});if(!disposed){rememberRemote(job);remoteUncertain=false;remoteSubmissionError='';}}catch{remoteUncertain=true;remoteSubmissionError='上一次准备已提交服务器任务 '+p.jobId+'，但暂时无法读取任务状态。';remoteProblem=remoteSubmissionError;}}
      else if(p.state==='failed'&&notSubmitted(p)){remoteUncertain=false;remoteSubmissionError='发布准备失败，尚未提交服务器任务。';remoteProblem=remoteSubmissionError;}
       else if(p.state==='failed'){remoteProblem='未取得上次发布的任务编号。请核对状态，勿重复发布。';remoteUncertain=true;}
     }
     return remoteActive(dockerJob)||remoteUncertain;
    }catch{if(preparationRecovered){preparationUnavailable=true;clearTimeout(preparationTimer);preparationTimer=setTimeout(()=>void recoverPreparation().then(()=>{if(!disposed){render();scheduleRemote();}}),3000);return true;}return false;}
   }
   async function refreshRemote(){
   if(disposed||!oaAvailable()||remoteLoading||!state.csrfToken)return;remoteLoading=true;
   try{if(!remotePhase||preparationRecovered)await recoverPreparation();const overview=await api('/docker-overview',{});if(disposed)return;
    remoteHistory=Array.isArray(overview.jobs)?overview.jobs.slice(0,20):[];remoteReleaseId=overview.releaseId||null;
    const current=remoteHistory.find(j=>j.jobId===dockerJob?.jobId);if(current)dockerJob=current;else if(!dockerJob&&remoteHistory[0])dockerJob=remoteHistory[0];
    const submitted=remoteUncertain?remoteHistory.find(j=>j.jobId!==remotePriorJob&&j.createdAt>=remoteSubmittedAt):null;if(submitted)dockerJob=submitted;
    if(remoteUncertain&&submitted?.jobId){dockerJob=await api('/docker-reconcile',{jobId:dockerJob.jobId});if(disposed)return;rememberRemote(dockerJob);if(dockerJob?.jobId===submitted.jobId&&['delivered','failed'].includes(dockerJob.status)){remoteUncertain=false;remoteSubmissionError='';}}
    remoteLoaded=true;remoteFailures=remoteUncertain?remoteFailures+1:0;remoteProblem=remoteUncertain?(submitted?'已找到任务，结果仍待核对。请勿重复发布。':'未找到本次任务。请联系管理员核对，勿重复发布。'):remoteSubmissionError;
   }catch(error){if(!disposed){remoteFailures++;remoteProblem='无法读取发布状态：'+error.message+(remoteUncertain?'。提交结果待核对，请勿重复发布。':'');}}
   finally{remoteLoading=false;if(!disposed){render();scheduleRemote();}}
  }
   const canManageRelease=()=>['刘道志','於天晨'].includes(state.user?.name);
  async function publishRemote(environment){
    if(!oaAvailable())return;
   if(environment==='test'&&!canManageRelease())return;
   if(inFlight()||remoteBlocked(environment,true))return;
   if(await recoverPreparation()){render();return;}
   clearPreviousDeployment();preparation=null;++preparationEpoch;remotePhase='正在核对 '+environment+' 发布计划';remoteProblem='';render();
   try{
    if(environment==='test'){await refreshRemote();if(!remoteReleaseId)throw new Error('没有可发布的 dev 版本，或 SSH 账号无 test 发布权限。');}
     const plan=await api(environment==='dev'?'/docker-plan':'/docker-promote',environment==='dev'?{}:{releaseId:remoteReleaseId});if(disposed)return;
    if(!plan.planId)throw new Error('服务器没有返回有效发布计划');
     const version=plan.head||plan.remote?.head;
     const impact=environment==='test'
      ?'复用 dev 镜像，不复制 dev 业务数据。\n无全库备份：按 dev 快照同步 test 库结构，保留兼容数据。未迁入的记录保留，之后可修正补导。'
       :'仅发布 OA 前端和后端，由服务器编译同一提交的源码。\nMCP 暂停，不参与本次发布。';
     if(!confirm('发布到 '+environment+'？\n版本：'+(version?version.slice(0,12):'与成功 dev 一致')+'\n'+impact+'\n启动时可能更新数据库；回退程序不会撤销数据库变更。'))return;
    remotePriorJob=dockerJob?.jobId||null;remoteSubmittedAt=Math.floor(Date.now()/1000);remotePhase=environment==='dev'?'正在准备 dev 源码（本机不编译）':'正在提交 test 同镜像发布';render();
     try{const result=await submitRemoteStart({planId:plan.planId,confirmation:true,databaseRiskAccepted:true});if(disposed)return;rememberRemote(result);acceptedJobId=result?.jobId||null;}
    catch(error){if(error.code==='RELEASE_PREPARATION_RUNNING'&&await recoverPreparation())return;if(notSubmitted(error)){remoteUncertain=false;remoteSubmissionError='发布未启动，尚未提交服务器任务：'+error.message;remoteProblem=remoteSubmissionError;return;}remoteUncertain=true;remoteSubmissionError=error.message;remoteProblem='提交未确认。请先核对状态，勿重复发布。';}
   }catch(error){if(!disposed)remoteProblem='发布未启动：'+error.message;}finally{if(!preparationRecovered)remotePhase='';if(!disposed){render();scheduleRemote();}}
  }
  async function restoreRemote(job){
    if(!oaAvailable())return;
   if(!canManageRelease())return;
   if(inFlight()||remoteBlocked(job.environment))return;
   if(job.environment==='dev'&&!hasOaImages(job))return;
   if(await recoverPreparation()){render();return;}
   const environment=job.environment;preparation=null;++preparationEpoch;remotePhase='正在核对 '+environment+' 历史镜像';remoteProblem='';render();
   try{
    const plan=await api('/docker-restore',{environment,jobId:job.jobId});if(disposed)return;
    if(!plan.planId)throw new Error('服务器没有返回有效恢复计划');
      if(!confirm('恢复 '+environment+' 到 '+(job.head?.slice(0,12)||'版本待核对')+'？\n原发布人：'+(job.actor||'服务器记录')+'\n切换 '+environment+' 的历史镜像，不重新编译，不影响另一环境。'+(environment==='dev'?'\n仅恢复 OA 前端和后端。MCP 暂停，不恢复历史 MCP 镜像。':'')+'\n数据库变更不会自动撤销；旧程序可能不兼容当前数据库。'))return;
    remotePriorJob=dockerJob?.jobId||null;remoteSubmittedAt=Math.floor(Date.now()/1000);remotePhase='正在提交 '+environment+' 版本恢复';render();
     try{const result=await submitRemoteStart({planId:plan.planId,confirmation:true,databaseRiskAccepted:true});if(disposed)return;rememberRemote(result);acceptedJobId=result?.jobId||null;}
    catch(error){if(error.code==='RELEASE_PREPARATION_RUNNING'&&await recoverPreparation())return;if(notSubmitted(error)){remoteUncertain=false;remoteSubmissionError='恢复未启动，尚未提交服务器任务：'+error.message;remoteProblem=remoteSubmissionError;return;}remoteUncertain=true;remoteSubmissionError=error.message;remoteProblem='恢复提交未确认。请先核对状态，勿重复恢复。';}
   }catch(error){if(!disposed)remoteProblem='恢复未启动：'+error.message;}finally{if(!preparationRecovered)remotePhase='';if(!disposed){render();scheduleRemote();}}
  }
  function safeMigration(value){
   if(!value||typeof value!=='object')return null;
   const result={};for(const key of ['migrationId','status','retryStatus'])if(typeof value[key]==='string')result[key]=value[key];
   for(const key of ['imported','pending','total','offset','limit','nextOffset'])if(Number.isSafeInteger(value[key])&&value[key]>=0)result[key]=value[key];
   if(typeof value.hasMore==='boolean')result.hasMore=value.hasMore;
   result.details=(Array.isArray(value.details)?value.details:[]).slice(0,50).map(item=>{const row={};for(const key of ['rowId','table','status','errorCode','reason'])if(typeof item?.[key]==='string'||key==='errorCode'&&Number.isSafeInteger(item?.[key]))row[key]=item[key];row.failedFields=Array.isArray(item?.failedFields)?item.failedFields.filter(x=>typeof x==='string'):[];return row;});return result;
  }
  function migrationView(job){if(!migrationViews.has(job.jobId))migrationViews.set(job.jobId,{report:null,problem:'',result:'',uncertain:false});return migrationViews.get(job.jobId);}
  async function loadMigrationReport(job,offset=0){
   const view=migrationView(job);view.problem='';
   try{const result=safeMigration(await api('/docker-migration-report',{jobId:job.jobId,offset,limit:50}));if(disposed)return;
    if(!result?.migrationId)throw new Error('invalid report');view.report={...result,offset:result.offset??offset,limit:result.limit||50};
    if(migrationUnsafe(result.retryStatus)||migrationUnsafe(result.status))view.uncertain=true;
   }catch(error){if(!disposed)view.problem='迁移报告读取失败'+(error.status?'（HTTP '+error.status+'）':'')+'；请稍后手动读取，未自动提交或重试。';}
  }
  function migrationCorrections(text){
   let corrections;try{corrections=JSON.parse(text);}catch{throw new Error('修正 JSON 格式无效，请输入 [{"rowId":"报告中的编号","mapping":{"列名":"修正值"}}]。');}
   if(!Array.isArray(corrections)||!corrections.length)throw new Error('请填写至少一行修正；无需修正时使用“重试全部待处理”。');
   const ids=new Set();for(const item of corrections){if(!item||typeof item!=='object'||typeof item.rowId!=='string'||!item.rowId.trim()||ids.has(item.rowId)||!item.mapping||typeof item.mapping!=='object'||Array.isArray(item.mapping)||!Object.keys(item.mapping).length)throw new Error('每项需要唯一 rowId 和非空 mapping 对象。');ids.add(item.rowId);
    for(const value of Object.values(item.mapping)){if(value===null||['string','boolean'].includes(typeof value)||typeof value==='number'&&Number.isFinite(value))continue;
     if(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&((typeof value.hex==='string'&&/^(?:[0-9a-fA-F]{2})*$/.test(value.hex))||value.$omit===true))continue;
     throw new Error('mapping 值仅支持 JSON 标量、偶数位十六进制 {"hex":"..."}，或删除源字段的 {"$omit":true}。');
    }
   }return corrections;
  }
  async function retryMigration(job,allPending=false){
   const view=migrationView(job);if(job.jobId!==remoteHistory.find(item=>item.environment==='test')?.jobId||!['delivered','accepted','ready'].includes(job.status)||!canManageRelease()||view.uncertain||inFlight()||remoteBlocked('test'))return;
   let corrections;try{corrections=allPending?[]:migrationCorrections(drafts.get('migration-corrections-'+job.jobId)||'');}catch(error){view.problem=error.message;return;}
   const summary=view.report||migrationSummary(job);if(!summary?.pending)return;
    if(!confirm('补导 test 数据？\n迁移：'+summary.migrationId+' · 任务：'+job.jobId+'\n'+(allPending?'重试全部 '+summary.pending+' 条待处理记录。':'提交 '+corrections.length+' 条人工修正，并重试待处理记录。')+'\n补导期间将短暂停止 test API / Web，完成后恢复。仅重试待处理记录，已迁入记录不会重复插入。'))return;
   view.problem='';view.result='';
   try{const result=safeMigration(await api('/docker-migration-retry',{jobId:job.jobId,confirmation:true,corrections}));if(disposed)return;
    if(!result?.migrationId)throw new Error('invalid retry response');
    view.report={...result,offset:result.offset??0,limit:result.limit||50};view.uncertain=migrationUnsafe(result.retryStatus)||migrationUnsafe(result.status);
    job.database={...job.database,migration:result,retryStatus:result.retryStatus||'complete'};
    view.result='补导已返回：已迁入 '+(result.imported??'—')+' 行，仍待处理 '+(result.pending??'—')+' 行。'+(result.pending?'请读取报告查看仍失败的字段和原因。':'');
    if(!view.uncertain)drafts.delete('migration-corrections-'+job.jobId);
    await loadMigrationReport(job,0);
   }catch{if(!disposed){view.uncertain=true;view.problem='补导结果未确认，test 服务可能仍处于维护中。禁止重复提交；请读取迁移报告并联系管理员核对原任务。不会自动重放请求。';}}
  }
  function renderMigration(status,job,allowRetry=job.jobId===remoteHistory.find(item=>item.environment==='test')?.jobId){
   const initial=safeMigration(migrationSummary(job));if(job.environment!=='test'||!initial?.migrationId)return;
   const view=migrationView(job),report=view.report,summary=report||initial,box=disclosure('migration-'+job.jobId);box.className='sg-utility';box.append(el('summary','test 数据迁移'+(summary.pending?' · '+summary.pending+' 条待处理':'')));
    box.append(row(fact('已迁入',summary.imported??'—'),fact('待处理',summary.pending??'—')));
    box.append(row(fact('迁移编号',summary.migrationId),fact('状态',summary.status||'待核对'),fact('总行数',summary.total??'—')));
   if(summary.pending)box.append(el('p','部分记录待处理不阻止程序发布；人工修正后可补导，已迁入记录不会重复插入。','sg-warning'));
   box.append(button(report?'刷新迁移报告':'读取完整迁移报告',()=>loadMigrationReport(job,report?.offset||0)));
   if(view.result)box.append(el('p',view.result,'sg-success'));if(view.problem)box.append(el('p',view.problem,'sg-warning'));
   if(view.uncertain||migrationUnsafe(job.database?.retryStatus)||migrationUnsafe(summary.retryStatus)||migrationUnsafe(summary.status))box.append(el('p','补导状态待管理员核对。请勿重复补导、发布 test 或恢复 test 镜像；仍可读取报告。','sg-warning'));
   const rows=summary.details||[];
   if(rows.length){const list=el('ul');for(const item of rows){const line=el('li');line.append(el('code',item.rowId||'编号待核对'),el('p','表：'+(item.table||'—')+' · 状态：'+(item.status||'待处理')+' · 失败字段：'+(item.failedFields?.join('、')||'—')),el('p',(item.errorCode?'['+item.errorCode+'] ':'')+({invalid_json:'JSON 格式无效，请修正为合法 JSON 后补导。',value_too_long:'字段值超出目标长度',unique_conflict:'主键或唯一键冲突',foreign_key:'引用的关联记录不存在或未迁入',missing_target_table:'dev 中不存在对应表，原记录已保留',removed_source_fields:'dev 中缺少原字段，原记录已保留',required_value:'缺少必填值',numeric_out_of_range:'数值超出目标范围',invalid_datetime:'日期时间格式无效',division_by_zero:'计算发生除零错误',expression_out_of_range:'计算结果超出范围',imported:'已成功落库',awaiting_import:'等待导入'}[item.reason]||item.reason||'无失败原因')));list.append(line);}box.append(list);}
   else if(report)box.append(el('p','当前页没有记录。','sg-muted'));
   if(report){const offset=report.offset||0,limit=report.limit||50,next=report.nextOffset??offset+limit,hasMore=report.hasMore??rows.length===limit;
    box.append(el('p','当前清单：第 '+(rows.length?offset+1:0)+'–'+(offset+rows.length)+' 行','sg-muted'));
    const previous=button('迁移报告上一页',()=>loadMigrationReport(job,Math.max(0,offset-limit))),forward=button('迁移报告下一页',()=>loadMigrationReport(job,next));previous.disabled=previous.disabled||offset===0;forward.disabled=forward.disabled||!hasMore;box.append(row(previous,forward));
   }else if(rows.length)box.append(el('p','以上仅为摘要，请读取完整迁移报告查看分页清单。','sg-muted'));
   if(allowRetry&&canManageRelease()&&summary.pending>0){
    const key='migration-corrections-'+job.jobId,label=el('label','按报告行号（rowId）填写修正 JSON'),field=el('textarea');field.sgDraftKey=key;field.value=drafts.get(key)||'';field.placeholder='[{"rowId":"报告中的编号","mapping":{"列名":"修正值"}}]';field.setAttribute('aria-label','迁移修正 JSON');field.disabled=state.busy;field.oninput=()=>drafts.set(key,field.value);label.append(field);
    box.append(label,el('p','mapping 支持 JSON 标量、二进制 {"hex":"00ff"}；已删除源字段可用 {"$omit":true} 明确归档省略。报告不展示原业务值。修正只保存在当前面板内存；重试会短暂停止 test API / Web。','sg-muted'));
    const corrected=button('确认修正并补导',()=>retryMigration(job)),all=button('重试全部待处理',()=>retryMigration(job,true));for(const action of [corrected,all])action.disabled=action.disabled||!['delivered','accepted','ready'].includes(job.status)||view.uncertain||inFlight()||remoteBlocked('test');box.append(row(corrected,all));
   }else if(allowRetry&&!canManageRelease()&&summary.pending>0)box.append(el('p','当前账号仅可读取报告，补导需要 test 发布权限。','sg-muted'));
   status.append(box);
  }
  function diagnosticDatabase(database){if(!database)return database;const migration=safeMigration(database.migration||(database.migrationId?database:null));return {status:database.status,...(database.backup?{backup:{id:database.backup.id,createdAt:database.backup.createdAt}}:{}),...(database.retryStatus?{retryStatus:database.retryStatus}:{}),...(migration?{migration}:{})};}
  function environmentLink(environment){const link=el('a','打开 '+environment+' 网站 ↗');link.href=environment==='dev'?'http://119.45.50.213:18081/':'http://119.45.50.213/';link.target='_blank';link.rel='noopener noreferrer';return link;}
   function renderRemoteDeploy(){
    if(!oaAvailable())return;
    const box=section('远程部署','remote');box.className+=' sg-remote-deploy';
    const recovery=section('历史镜像恢复','recovery');
    const dev=button('发布 dev',()=>publishRemote('dev'),true),test=button('发布 test',()=>publishRemote('test'));
     if(inFlight()){dev.disabled=true;test.disabled=true;}
     if(remoteBlocked('dev',true))dev.disabled=true;
    if(remoteBlocked('test',true))test.disabled=true;
    const environments=el('div',undefined,'sg-environments');
     const columns=el('div',undefined,'sg-console-columns');columns.setAttribute('aria-hidden','true');columns.append(el('span','环境'),el('span','最近成功部署'),el('span','操作'));environments.append(columns);
     const help=disclosure('release-help');help.className='sg-utility';help.append(el('summary','发布规则'),el('p','dev 可由团队 SSH 成员发布；test 仅指定管理员可发布。两环境数据库独立。','sg-muted'),el('p','dev 仅发布 OA 前端和后端，MCP 暂停。','sg-muted'),el('p','test 不做全库备份，直接同步 test 原库为 dev 完整结构并保留兼容数据；待处理行不阻止发布，保留记录与安全原因，人工修正后补导。','sg-warning'),el('p','历史恢复不回退数据库；dev 仅恢复 OA 前后端镜像。','sg-muted'));
    const recordedJob=dockerJob&&!priorDeploymentIds.has(dockerJob.jobId)?dockerJob:null;
     const activeJob=[recordedJob,...remoteHistory].find(remoteActive);
     const liveJob=!remotePhase&&!remoteProblem&&!remoteUncertain?activeJob:null;
     const visibleJob=liveJob||recordedJob;
    const hasCurrent=Boolean(remotePhase||liveJob||remoteUncertain||ownPending());
     const status=card(hasCurrent?'当前任务':remoteProblem?'发布状态':preparation?'提交准备记录':'服务器状态');
     if(hasCurrent||remoteProblem)status.className+=' sg-task';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
     if(remotePhase||liveJob)status.append(progressNode(remotePhase?(preparationPolling?(preparationNames[preparation?.stage]||'准备发布'):remotePhase):(liveJob.environment||'dev')+' · '+jobLabel(liveJob),null));
     if(preparationRecovered)status.append(el('p','正在跟踪上一次任务，请勿重复发布。关闭面板不影响后台任务。','sg-muted'));
     if(preparationPolling){status.append(row(fact('准备耗时',seconds(Date.now()-preparationStarted)),...(preparation?[fact('本步骤',seconds(preparation.stageElapsedMs))]:[]),...(preparation?.stage==='source-downloading'&&Number.isFinite(preparation.bytes)?[fact('已下载',(preparation.bytes/1048576).toFixed(1)+' MiB')]:[])));if(preparationUnavailable)status.append(el('p','暂时无法读取进度，仍在等待原请求。','sg-muted'));}
    if(preparation){
      if(!preparationPolling)status.append(row(fact('准备耗时',seconds(preparation.elapsedMs))));
     if(Array.isArray(preparation.completedStages)&&preparation.completedStages.length){const timings=disclosure('preparation-timings');timings.append(el('summary','准备步骤耗时'));for(const step of preparation.completedStages)if(preparationNames[step.stage])timings.append(el('p',preparationNames[step.stage]+'：'+seconds(step.durationMs),'sg-muted'));status.append(timings);}
    }
    if(ownPending()&&!remotePhase&&!remoteProblem)status.append(el('p','服务器已接收任务，正在核对执行状态。','sg-muted'));
     if(remoteProblem)status.append(renderSchemaRefusal(displayText(remoteProblem),el,disclosure)||el('p',errorFeedback(displayText(remoteProblem)).detail,'sg-warning'));
    if(remoteUncertain&&!remoteProblem)status.append(el('p','提交结果待核对，请勿重复操作。','sg-warning'));
    const beforeSchemaFailure=!remotePhase&&visibleJob?.environment==='test'&&preDdlFailure(visibleJob)&&!remoteActive(visibleJob)&&!priorDeploymentIds.size&&remoteBlocked()&&!remoteBlocked('test',true);
     if(beforeSchemaFailure)status.append(el('p','上次发布在修改库结构前失败。可重新申请发布，服务器会再次检查。','sg-warning'));
     if(remoteBlocked('test',true))status.append(el('p','test 仍在数据库维护中。发布和恢复已暂停，请联系管理员。','sg-warning'));
     if(unresolvedDevMcp())status.append(el('p','dev 与 MCP 的上次切换结果待核对，请勿重复发布。先重新核对状态，必要时由管理员核对旧任务并完成 OA 独立发布迁移。','sg-warning'));
    if(!remotePhase&&!remoteProblem&&!remoteUncertain&&!liveJob&&!preparation&&!remoteLoaded)status.append(el('p','正在读取服务器状态…','sg-muted'));
     if(!hasCurrent&&!remoteProblem&&remoteLoaded&&!visibleJob&&!remoteHistory.length)status.append(el('p','暂无部署记录。','sg-muted'));
    // Historical status never drives a progress bar or masquerades as an active job.
    const record=visibleJob&&!liveJob?card('最近任务记录'):null;
    if(record)record.className+=' sg-history';
    const jobCard=liveJob?status:record;
    if(visibleJob&&jobCard){
     if(!liveJob)jobCard.append(el('strong',(visibleJob.environment||'dev')+' · '+jobLabel(visibleJob)));
      jobCard.append(row(fact('版本',visibleJob.head?.slice(0,12)||'—'),fact('发布人',visibleJob.actor||visibleJob.user||'服务器记录'),fact('时间',visibleJob.createdAt?new Date(visibleJob.createdAt*1000).toLocaleString():'时间待确认')));
      if(oaOnly(visibleJob))jobCard.append(el('p','仅部署 OA，MCP 暂停。','sg-muted'));
      else if(visibleJob.environment==='dev'){
       const mcp=visibleJob.mcp;
       if(mcp){const labels={prepared:'产物已核对',applying:'正在更新',verified:'运行版本已核验',uncertain:'结果待核对',failed:'未通过'};jobCard.append(row(fact('MCP 版本',typeof mcp.head==='string'?mcp.head.slice(0,12):'—'),fact('MCP 状态',mcp.deploymentMode==='compose'?(labels[mcp.status]||'待核对'):'旧版独立服务记录')));
        if(mcp.deploymentMode==='compose'&&typeof mcp.imageId==='string')jobCard.append(row(fact('MCP 镜像',mcp.imageId.slice(0,19))));
        if(mcp.reconnectRequired)jobCard.append(el('p',mcp.status==='verified'?'MCP 运行版本已核验，原连接令牌已失效；请重新登录连接。':'MCP 已请求重启，原连接令牌可能失效；请重新登录连接。','sg-warning'));
        if(mcp.authAcceptance==='pending-reconnect')jobCard.append(el('p',mcp.reconnectRequired?'运行版本核验不包含登录后的业务验收；重新连接后请核对 MCP 专用会话。':'运行版本核验不包含登录后的业务验收；请核对 MCP 专用会话。','sg-muted'));
       }else jobCard.append(el('p','该历史记录未包含 MCP 配套验收信息。','sg-muted'));
      }
     if(['pending','running','uncertain'].includes(visibleJob.status)&&visibleJob.activity?.state!=='active'&&visibleJob.activity?.state!=='interrupted')jobCard.append(el('p',visibleJob.activity?'未确认进程仍在执行。':'服务器不支持进程核验。','sg-muted'));
     if(typeof visibleJob.elapsedSeconds==='number')jobCard.append(el('p','耗时 '+Math.round(visibleJob.elapsedSeconds)+' 秒','sg-muted'));
     if(visibleJob.stage==='db-restored'||visibleJob.database?.status==='restored')jobCard.append(el('p','test 数据库已恢复，发布仍失败。','sg-warning'));
     if(visibleJob.database?.backup?.id)jobCard.append(el('p','数据库备份：'+visibleJob.database.backup.id+(Number.isSafeInteger(visibleJob.database.backup.createdAt)&&visibleJob.database.backup.createdAt>=0&&visibleJob.database.backup.createdAt<=253402300799?' · '+new Date(visibleJob.database.backup.createdAt*1000).toLocaleString():''),'sg-muted'));
     if(!remoteProblem&&['failed','uncertain'].includes(visibleJob.status))jobCard.append(el('p',visibleJob.errorSummary||'执行结果未确认。可复制排查信息交给管理员。','sg-warning'));
    }
    const diagnostics=el('div',undefined,'sg-diagnostics');
    if(visibleJob||remoteSubmissionError){
     const detail=disclosure('release-diagnostics');detail.className='sg-utility';detail.append(el('summary','排查信息'));
      const info=JSON.stringify({...(visibleJob?{jobId:visibleJob.jobId,environment:visibleJob.environment,deploymentMode:visibleJob.deploymentMode,head:visibleJob.head,status:visibleJob.status,stage:visibleJob.stage,activity:visibleJob.activity,database:diagnosticDatabase(visibleJob.database),mcp:visibleJob.mcp?{head:visibleJob.mcp.head,status:visibleJob.mcp.status,manifestSha256:visibleJob.mcp.manifestSha256,reconnectRequired:visibleJob.mcp.reconnectRequired,authAcceptance:visibleJob.mcp.authAcceptance}:undefined,errorCode:visibleJob.errorCode,errorSummary:visibleJob.errorSummary,errorDetails:visibleJob.errorDetails}:{}),...(remoteSubmissionError?{submissionError:remoteSubmissionError,submissionUncertain:remoteUncertain,priorJobId:remotePriorJob,submittedAt:remoteSubmittedAt}:{})},null,2);
     detail.append(el('pre',info),button('复制排查信息',async()=>{if(!globalThis.navigator?.clipboard?.writeText)throw new Error('剪贴板不可用，请展开排查信息手动复制。');await navigator.clipboard.writeText(info);message('排查信息已复制。');}));diagnostics.append(detail);
    }
    if(remoteProblem||remoteUncertain||ownPending()||visibleJob?.status==='uncertain')diagnostics.append(button('重新核对状态',async()=>{if(!remoteUncertain&&visibleJob?.jobId)rememberRemote(await api('/docker-reconcile',{jobId:visibleJob.jobId}));remoteFailures=0;await refreshRemote();}));
    const versionsByEnvironment=[];
    for(const environment of ['dev','test']){
      const jobs=remoteHistory.filter(job=>job.environment===environment&&job.status==='delivered'&&job.head),latest=jobs[0];
     const entry=el('div',undefined,'sg-environment');
      const identity=el('div',undefined,'sg-console-identity');
      const mark=el('span',environment==='dev'?'D':'T','sg-env-mark sg-env-'+environment);mark.setAttribute('aria-hidden','true');
      const name=el('div',undefined,'sg-environment-name');name.append(el('strong',environment),el('span',environment==='dev'?'开发环境':'测试环境','sg-muted'));identity.append(mark,name);
      const release=el('div',undefined,'sg-environment-release');
      release.append(el('span','最近成功部署','sg-console-mobile-label'));
      if(latest){
        const version=el('div',undefined,'sg-console-version');const verified=environment!=='dev'||oaOnly(latest)||mcpPairMatches(latest);version.append(el('code',latest.head.slice(0,12)),el('span',oaOnly(latest)?'OA 部署成功':verified?'成功':latest.mcp?'旧版记录／配套待核对':'仅系统（旧记录）',verified?'sg-console-success':'sg-muted'));release.append(version);
       const meta=[latest.createdAt?new Date(latest.createdAt*1000).toLocaleString('zh-CN',{hour12:false}):'时间待确认',latest.actor||'服务器记录'];
       if(Number.isFinite(latest.elapsedSeconds))meta.push(Math.round(latest.elapsedSeconds)+' 秒');
       release.append(el('span',meta.join(' · '),'sg-console-meta'));
      }else release.append(el('span',remoteLoaded?'暂无成功记录':'正在读取记录…','sg-console-meta'));
      const link=environmentLink(environment);link.textContent='访问网站 ↗';link.setAttribute('aria-label','打开 '+environment+' 网站');
      const actions=el('div',undefined,'sg-environment-actions');actions.append(link);
      if(environment==='dev')actions.append(dev);else if(canManageRelease())actions.append(test);else actions.append(el('span','只读','sg-muted'));
      entry.append(identity,release,actions);environments.append(entry);
      const versions=card(environment+' 镜像');versions.className+=' sg-history';
      if(environment==='test'&&remoteBlocked('test')&&!remoteBlocked('test',true))versions.append(el('p','上次 test 任务需核对。镜像恢复暂不可用。','sg-warning'));
     const history=disclosure('release-history-'+environment);history.className='sg-release-history';history.append(el('summary',environment+' 版本历史（'+jobs.length+'）'));
     if(!jobs.length)history.append(el('p','暂无可恢复的成功镜像。','sg-muted'));
      for(const job of jobs){const entry=el('div',undefined,'sg-release-history-row');const restore=button('恢复到此版本',()=>restoreRemote(job));restore.disabled=state.busy||inFlight()||remoteBlocked(environment)||(environment==='dev'&&!hasOaImages(job));const info=el('div',undefined,'sg-release-history-info');info.append(el('code',job.head.slice(0,12),'sg-release-version'),el('span',job.actor||'服务器记录','sg-release-actor'),el('time',job.createdAt?new Date(job.createdAt*1000).toLocaleString('zh-CN',{hour12:false}):'时间待确认','sg-release-time'));if(environment==='dev'&&!hasOaImages(job))info.append(el('span','OA 前后端镜像不完整，无法恢复','sg-muted'));entry.append(info);if(canManageRelease())entry.append(restore);history.append(entry);}
     versions.append(history);versionsByEnvironment.push(versions);
    }
    const recoveryView=activeView==='recovery';
      if(hasCurrent||remoteProblem||preparation||beforeSchemaFailure||remoteBlocked('test',true)||unresolvedDevMcp()||!remoteLoaded||(!visibleJob&&!remoteHistory.length)) (recoveryView?recovery:box).append(status);
     box.append(environments);
      if(!recoveryView&&record&&(visibleJob.status!=='delivered'||!remoteHistory.some(j=>j.jobId===visibleJob.jobId)||oaOnly(visibleJob)||(visibleJob.environment==='dev'&&visibleJob.mcp))) box.append(record);
    const testJob=remoteHistory.find(job=>job.environment==='test');
    const utilities=disclosure('release-tools');utilities.className='sg-release-tools';utilities.append(el('summary','部署详情与工具'));
     if(testJob){const migration=safeMigration(migrationSummary(testJob));const actionable=migration?.pending>0||migrationUnsafe(migration?.retryStatus)||migrationUnsafe(migration?.status)||migrationUnsafe(testJob.database?.retryStatus);const reports=actionable?el('div',undefined,'sg-migration-callout'):utilities;renderMigration(reports,testJob);if(actionable)box.append(reports);}
     utilities.append(help);box.append(utilities);
    if(recoveryView){
      if(remoteProblem||remoteUncertain||ownPending()||visibleJob?.status==='uncertain')recovery.append(diagnostics);
     }else if(visibleJob||remoteSubmissionError||remoteProblem||remoteUncertain)(hasCurrent||remoteProblem?status:visibleJob?.status==='uncertain'?box:utilities).append(diagnostics);
    recovery.append(row(button('刷新镜像历史',refreshRemote)),grid(...versionsByEnvironment));
    if(['remote','recovery'].includes(activeView)&&!remoteLoaded&&!remoteLoading&&!remoteFailures&&!state.busy)queueMicrotask(()=>void refreshRemote());
   }
  function expected(repo){return {expectedHead:repo.head,expectedFingerprint:repo.fingerprint,expectedBranch:repo.branch,expectedRepository:repo.repository,expectedBaseBranch:repo.baseBranch};}
 function loading(box,text){const node=el('div');node.setAttribute('role','status');node.append(el('p',text));box.append(node);}
 function renderSourceRestore(repo){
  const branch=collaborationBranch(),box=section('历史源码恢复','recovery'),onBranch=repo.branch===branch;
  const historyAction=card('选择恢复版本',
   el('p','先读取远程提交，再预览要恢复的版本。预览不会修改源码。','sg-muted'));
  const refresh=button('读取历史提交',()=>loadSourceHistory());
  refresh.disabled=refresh.disabled||!onBranch;
  historyAction.append(row(refresh));
  if(!onBranch){
   historyAction.append(el('p',`请先切换到 ${branch}，再读取历史或恢复源码。`,'sg-warning'));
   box.append(historyAction);
   return;
  }
  if(sourceResult)box.append(card('恢复结果',el('p',displayText(sourceResult.text),sourceResult.failed?'sg-warning':'sg-success')));
  if(sourcePreview){
   const preview=sourcePreview,review=card('恢复预览');
   sourcePreviewAnchor=el('p',`恢复目标：${preview.target}`);
   sourcePreviewAnchor.setAttribute('tabindex','-1');
   review.append(sourcePreviewAnchor,row(fact('远程目标',`${preview.repository} / ${preview.branch}`),fact('本地目录',repo.directory)),
    el('p','远程会新增恢复提交并保留 Git 历史；本地受管源码会被覆盖。此操作不部署，也不修改数据库。','sg-warning'),
    el('p','本地未提交的受管修改会丢弃，本地独有提交不合入。未跟踪和忽略文件会保留；如与目标路径冲突，恢复会停止。请先暂停其他程序对本项目的写入。','sg-warning'));
   for(const [key,label,items] of [
    ['远程代码差异','远程差异',preview.changes],
    ['本地受管文件覆盖清单','本地覆盖清单',preview.localOverwriteChanges||[]],
    ['本地未提交状态（受管修改将被覆盖，未跟踪文件保留）','本地未提交状态',preview.localChanges],
   ]){
    const details=disclosure('source-restore-'+key);
    details.append(el('summary',label+'（'+items.length+' 项）'));
    if(items.length){
     const list=el('ul');
     for(const item of items)list.append(el('li',item.status+'  '+item.path));
     details.append(list);
    }else details.append(el('p','无。','sg-muted'));
    review.append(details);
   }
   review.append(row(button('确认恢复并覆盖本地',async()=>{
    if(!confirm(`将 ${preview.repository} 的 ${preview.branch} 恢复到 ${preview.target}？\n远程会新增恢复提交，不合并当前代码；本地未提交的受管修改会被覆盖。\n未跟踪和忽略文件会保留；路径冲突会停止。服务器镜像和数据库不变。`))return;
    sourcePreview=null;sourceHistory=null;state.diff=null;state.pushResult=null;state.pullResult=null;
    try{
     const result=await api('/source-restore',{directory:repo.directory,previewId:preview.previewId,confirmedOverwrite:true});
     sourceResult=result.needsAction||!result.localUpdated||!result.remoteUpdated?{
      text:`恢复未全部完成：${result.message||'请核对状态'}。\n远程：${result.remoteUpdated===true?'已更新':result.remoteUpdated===false?'未确认更新':'结果未知'}；本地：${result.localUpdated?'已更新':'未完成'}。恢复提交：${result.head||'待核对'}。请先核对两端状态，不要直接重试恢复或拉取合并。`,failed:true,
     }:{text:`远程 ${branch} 和本地受管源码已恢复。恢复提交：${result.head}。未部署，未修改数据库。`,failed:false};
    }catch(error){sourceResult={text:'恢复结果未确认。请先核对远程提交和本地状态，不要重试恢复或拉取合并。\n'+errorFeedback(displayText(error.message)).detail,failed:true};}
    try{await inspect();}catch(error){sourceResult={text:sourceResult.text+' 刷新失败：'+error.message,failed:true};}
    // Present the distinct remote and local results in the recovery card.
   },true),button('取消恢复',async()=>{sourcePreview=null;})));
   box.append(review);
  }
  if(sourceHistory){
   const historyList=disclosure('source-history-list');
   historyList.append(el('summary',`历史提交 · 第 ${sourceHistory.page} 页（${sourceHistory.commits.length} 项）`),
    el('p',`远程基线：${sourceHistory.remoteHead}`,'sg-muted'));
   if(!sourceHistory.commits.length)historyList.append(el('p','没有可显示的历史提交。','sg-muted'));
   for(const commit of sourceHistory.commits){
    const entry=el('div',undefined,'sg-release-history-row'),info=el('div',undefined,'sg-release-history-info');
    info.append(el('code',commit.sha.slice(0,12),'sg-release-version'),el('span',commit.subject),el('span',commit.author,'sg-release-actor'),el('time',commit.date,'sg-release-time'));
    entry.append(info,button('预览此版本',async()=>{
     sourcePreview=null;sourceResult=null;
     sourcePreview=await api('/source-restore-preview',{directory:repo.directory,...expected(repo),target:commit.sha,remoteHead:sourceHistory.remoteHead});
     focusSourcePreview=true;
     message('预览已生成，尚未恢复。请核对覆盖范围。');
    }));
    historyList.append(entry);
   }
   const previous=button('上一页',()=>loadSourceHistory(sourceHistory.page-1)),next=button('下一页',()=>loadSourceHistory(sourceHistory.page+1));
   previous.disabled=previous.disabled||sourceHistory.page<=1;
   next.disabled=next.disabled||!sourceHistory.hasMore;
   historyList.append(row(previous,next));
   historyAction.append(historyList);
  }
  box.append(historyAction);
 }
 function renderCode(repo){
  renderSourceRestore(repo);
  const branch=collaborationBranch(),afterPush=oaAvailable()?'如需在线测试，推送后另行发布 dev。':'请按项目要求完成验证。';
  const code=section('代码同步','code'),changes=(repo.changes||[]).filter(c=>!unmerged(c)),onDev=repo.branch===branch;
  const hasConflict=conflicted(repo),known=repo.comparisonKnown===true;
  const ahead=Number.isSafeInteger(repo.ahead)?repo.ahead:0,behind=Number.isSafeInteger(repo.behind)?repo.behind:0,hasChanges=(repo.changes||[]).length>0;
  const canPush=onDev&&!hasConflict&&(hasChanges||!known||ahead>0);
  const status=card('分支状态',row(fact('当前分支',repo.branch),fact('协作分支',branch),
   fact('本地改动',(repo.changes||[]).length+' 个文件'),fact('待推送',known?ahead+' 个提交':'未知'),fact('待同步',known?behind+' 个提交':'未知')),
   el('p',hasConflict?'本地有未解决的冲突，请先在编辑器处理。':!onDev?'当前不在协作分支。':!known?'远程状态还不确定，建议先同步。':ahead&&behind?'本地和远程都有新提交，推送前会再次检查。':behind?'远程有新提交，建议先同步。':ahead?'本地有未推送的提交。':hasChanges?'本地有待提交的改动。':'本地提交与最近一次获取的远程记录一致。',hasConflict?'sg-warning':'sg-muted'));
  const sync=card('同步最新代码');
  if(!onDev){
   sync.append(el('p',`切换前请保存旧分支的工作。旧分支会保留，但其独有提交不会自动带到 ${branch}；有未提交改动时不能切换。`,'sg-warning'),
    row(button(`切换到 ${branch}`,async()=>{
     if(!confirm(`切换到 ${branch}？如果本地没有该分支，将从远程创建。\n旧分支会保留，代码不会自动合并。请先确认旧分支的工作已保存。`))return;
     await api('/switch-dev',{directory:repo.directory,...expected(repo)});
     state.pushResult=null;state.pullResult=null;
     await inspect();
     message(`已切换到 ${branch}，可以同步最新代码。`);
    },true)));
  }else sync.append(el('p',`从远程 ${branch} 获取最新代码。同步和推送时都会重新核对，不只依赖当前显示的记录。`,'sg-muted'));
  const pull=button(state.pulling?'正在同步…':'同步最新代码',async()=>{
   if(!onDev)throw new Error(`请先切换到 ${branch}。`);
   if(!confirm(`同步 ${branch}？不会提交或推送。\n先检查远程更新与本地改动能否合并；有冲突或本地又有改动则不写入。\n同步后请审查、自测。`))return;
   const sid=options.getSessionId?.();noticeStatus='';state.pushResult=null;
   state.pulling=true;state.pullResult=null;render();
   try{
    const result=await api('/sync-dev',{directory:repo.directory,...expected(repo)});
    state.pullResult={text:result.conflict?'同步检查发现冲突，未写回开发目录：'+result.files.join('、')+'。':result.needsAction?'检查已完成，未整合到开发目录：'+(result.message||result.reason||'当前状态无法安全写回，请先确认整合方案。'):`已同步 ${branch} 的最新代码，本地工作已保留。请先审查改动并自测。${afterPush}`,failed:Boolean(result.conflict||result.needsAction)};
    await inspect();
    if(!result.conflict&&!result.needsAction){
     const fresh=state.repo;
     state.pullResult.text=`已同步 ${branch} 的最新代码，本地工作已保留。`+((fresh.changes||[]).length?'请审查改动并自测，再提交推送。':fresh.comparisonKnown!==true?'远程对比状态还需核对。':fresh.ahead>0?'有本地提交待推送，请先审查并自测。':'没有待提交或待推送的内容。');
    }
    if(result.conflict)await notifyConflict(result,sid);
   }catch(error){state.pullResult={text:'同步未确认完成：'+error.message,failed:true};}finally{state.pulling=false;}
  });
  pull.disabled=state.busy||!onDev;
  sync.append(row(pull,button('刷新改动',inspect)));
  if(state.pulling)loading(sync,`正在从 ${branch} 获取并检查最新代码…`);
  else if(state.pullResult)sync.append(el('p',state.pullResult.text,state.pullResult.failed?'sg-error':'sg-success'));
  code.append(grid(status,sync));

  const review=card('审查改动',el('p',changes.length?`提交包含全部 ${changes.length} 个改动文件，包括暂存和未跟踪文件。`:hasConflict?'请先解决本地冲突。':'没有待提交的文件。','sg-muted'));
  if(changes.length){
   const files=disclosure('changed-files');files.append(el('summary',`改动文件（${changes.length}）`));
    const list=el('ul');
   for(const c of changes){
    const item=el('li');
    item.append(el('code',c.status,'sg-pill'),el('span',' '+c.path));
    list.append(item);
   }
   files.append(list);review.append(files);
  }
  if(!hasConflict)review.append(row(button('查看差异',async()=>{state.diff=await api('/diff',{directory:state.directory});})));
  if(noticeStatus)review.append(el('p',noticeStatus,'sg-warning'));
  if(state.diff&&!hasConflict){
   review.append(el('pre',state.diff.diff||'没有文本差异。请在编辑器中查看新文件和二进制文件。'));
   if(state.diff.truncated)review.append(el('p','差异已截断，请在编辑器查看完整内容。','sg-warning'));
  }
  code.append(review);

  const push=section('提交并推送','code');
  const action=card('提交与推送',el('p','推送只更新团队仓库，不会自动部署。','sg-muted'));
  const msg=input('提交说明，例如：完成请假审批页面');
  if(hasChanges){
   const label=el('label','提交说明');
   msg.setAttribute('aria-label','提交说明');
   label.append(msg);action.append(label);
  }else action.append(el('p',known&&ahead===0?'没有待提交或待推送的内容。':known?`将推送已有的 ${ahead} 个本地提交，不创建空提交。`:'远程状态还不确定。可先同步，也可在确认后核对并推送已有提交。','sg-muted'));
  const submit=button(state.pushing?'正在提交…':hasChanges?`提交并推送到 ${branch}`:!known?'核对并推送现有提交':ahead>0?`推送 ${ahead} 个提交到 ${branch}`:'暂无待推送内容',async()=>{
   if(!onDev)throw new Error(`请先切换到 ${branch}。`);
   if(!canPush)throw new Error('当前没有可安全推送的内容，请刷新状态。');
   if(hasChanges&&!msg.value.trim())throw new Error('请填写提交说明。');
   if(!confirm(`${hasChanges?'提交并推送改动':'核对并推送现有提交'}到 ${branch}？\n请先审查、自测。若合入远程更新，推送前会再次确认。\n推送不会部署。`))return;
   const sid=options.getSessionId?.();noticeStatus='';
   state.pushing=true;state.pushResult=null;render();
   try{
    let result=await api('/push',{directory:repo.directory,...expected(repo),message:msg.value.trim()||'推送已保存的提交',confirmedSelfTest:true});
    if(result.needsReview&&!result.conflict){
     state.pushResult={text:'已整合远程更新，尚未推送。正在刷新本地状态…',failed:false};
     await inspect();
     const merged=state.repo;
     if(!disposed&&merged?.directory===repo.directory&&merged.branch===repo.branch&&merged.repository===repo.repository&&confirm(`已合入 ${branch} 的最新代码，尚未推送。\n如需审查或自测，请先取消；本地合并结果会保留。\n推送不会部署。`)){
      result=await api('/push',{directory:merged.directory,...expected(merged),message:msg.value.trim()||'推送已保存的提交',confirmedSelfTest:true});
     }
    }
    state.pushResult={text:result.conflict?`整合最新 ${branch} 时发现冲突，未写回开发目录，也未推送：`+result.files.join('、')+'。':result.needsReview?`已整合远程更新，尚未推送。请先查看差异并自测，再推送。${afterPush}`:`已推送到共用 ${branch}。`,failed:Boolean(result.conflict)};
    try{await inspect();if(result.conflict)await notifyConflict(result,sid);}catch(error){state.pushResult={text:state.pushResult.text+' 刷新失败：'+error.message,failed:true};}
   }catch(error){state.pushResult={text:pushFailureMessage(error),failed:true};try{await inspect();}catch{}}finally{state.pushing=false;}
  },hasChanges||known&&ahead>0);
  submit.disabled=state.busy||!canPush;
  action.append(row(submit));
  if(state.pushing){
   if(state.pushResult)action.append(el('p',state.pushResult.text,'sg-muted'));
   loading(action,`正在核对 ${branch}…`);
  }else if(state.pushResult)action.append(el('p',state.pushResult.text,state.pushResult.failed?'sg-error':'sg-success'));
  if(state.pushResult&&!state.pushResult.failed&&!hasChanges&&known&&ahead===0&&oaAvailable()){
   action.append(row(button('前往发布 dev',async()=>{activeView='remote';await refreshRemote();})));
  }
  push.append(action);
 }
state.directory=savedProject();
 render();void run(async()=>{await refreshStatus();await reconciliation;if(disposed)return;if(!updateResult)await checkUpdate();if(disposed||!state.directory)return;try{await inspect();}catch(error){if(!disposed)message('无法恢复上次项目，已保留路径，请检查目录或重新选择：'+error.message,true);}});
 return()=>{disposed=true;++loginGeneration;clearTimeout(timer);clearTimeout(cloneTimer);clearTimeout(remoteTimer);clearTimeout(preparationTimer);++preparationEpoch;root.replaceChildren();};
}
