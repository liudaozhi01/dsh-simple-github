# 0.15.43 起：OA 独立发布，MCP 暂停

只更新插件不会改变服务器。新客户端和旧联合发布入口不混用。以下为管理员一次性迁移要求，不由插件自动执行：

1. 暂停新提交，核对没有运行中、待核实或未恢复的发布及数据库任务。记录现有 OA、MCP 镜像 ID、容器身份和健康状态，安全备份受控程序、配置、主 Compose、镜像覆盖文件和反向代理配置。保留历史记录及镜像。
2. 先关闭 dev MCP 对外路由，按项目及服务标签核实身份，停止并移除该项目的 MCP 容器，禁用遗留独立 MCP 服务及自动启动。核实 18767 无监听，旧地址不可调用。不要停止整套 Compose、删除数据卷或仅停止容器而保留自动启动配置。
3. 从 dev 主 Compose 和镜像覆盖文件移除 mcp 服务及相关依赖，仅保留原 api、web、db 和原 api/web 镜像覆盖。核对其他配置和数据库不变。成套更新受控入口 team-release-entry.py、代理 team-release-broker.py、引擎 temporary-release.py 和构建器 team-release-build.py，沿用原受控路径、所有权与权限。禁止混用新旧程序。保持 profile、成员授权、数据库保护和状态目录不变。
4. 检查计划返回 deploymentMode=oa-only、capabilities.oaOnlyRelease=1；确认后发布只构建、切换并验收 api/web，核对数据库容器未变，MCP 仍不可用。旧成功记录的恢复只使用 api/web；test 仍按原数据库规则晋级。若失败，停止操作并核对任务；按需恢复配套的旧程序与配置和对应的 OA 镜像，不允许旧 MCP 接入未经验证的后端。
5. 恢复 MCP 是单独变更，须先核对后端契约、权限与业务验收，再另行批准启用。下文仅作旧版历史说明，不能作为本版安装步骤。

## 历史：OA 与 MCP 同 Compose 发布

状态：0.15.40 本地候选，未安装插件、未更新服务器、未执行线上发布。取代未安装的 0.15.39 独立用户服务方案。

## 运行与发布边界

- 仅现有西安 OA 的团队 `dev` 发布新增 `mcp` 服务；同一份 Git 提交构建 `api`、`web`、`mcp`，复用原 Compose 项目、数据库和发布锁。`test` 仍只晋级 `api` / `web`，不启动或改动 dev MCP。
- MCP 独立非 root 容器，通过现有 `internal` 网络上的固定内部地址 `http://api:8081` 调用 OA；仍使用 `/auth/mcp/login`、原权限校验、同源保护和审计。不是把 MCP 业务搬进数据库或 Java 主进程。
- 对外继续使用 `https://xian-dev.thoughtvision.com.cn/oa-mcp/mcp`。现有 Nginx 转发到 `127.0.0.1:18767`，容器只映射此回环端口；不新增公网监听。
- 编译后端导出契约，与同提交的完整 MCP 快照强类型比对。固定五文件为 `remote_mcp.py`（镜像内 `remote_https.py`）、`oa_mcp.py`、`system_actions.py`、`backend_contract_runtime.py`、`backend_contract_snapshot.json`；镜像携带提交与文件摘要标记。不执行上传的 Python 脚本作为宿主 root helper。
- 归档摘要与计划绑定说明收到的是预期上传包；这不等于服务器再次从 GitHub 独立证明每个源码字节。运行版本和健康核验也不等于登录后业务或 Agent 审计验收。

## 一次性启用准备（管理员另行操作）

本说明不授权自动执行以下步骤。操作前确认维护窗口、无在途发布，并保留原配置、受控发布程序、旧 MCP 代码和服务的私有备份；不把密码、令牌或完整配置写入交付日志。

1. 将本地 OA 连接器改动正常纳入要发布的 Git 提交；不要只安装插件而遗漏 `remote_mcp.py` 的容器参数适配。
2. 成套更新已审查的受控程序：`temporary-release.py`、`team-release-broker.py`、`team-release-build.py`、`team-release-entry.py`，以及新增 `mcp-compose.py`。使用现有固定安装目录及权限，新 helper 对应 `/usr/local/libexec/xian-oa-mcp-compose.py`。保持原 Unix 成员授权、root 所有权及不可写保护；不要关闭 `ProtectHome`，不要执行用户上传的 helper。
3. 在现有 root 所有的 broker 配置增加可选字段 `mcpPythonImage`，值为真实审核的 Python 3.11+ slim 镜像 `仓库@sha256:摘要`，并确认服务器目标架构可运行。必须是固定摘要；不接受 `latest`、裸标签或虚构摘要。旧三字段配置仍可读取历史，但未配置此值不能开始新的 dev 容器构建。无需改变已有 `profile` 或其指纹。
4. 保留原 `api` / `web` / `db` 配置，仅向同一 `compose.yaml` 添加 `mcp`。以 `mcp-compose.py` 的 `canonical_mcp_service(image)` 为唯一模板，不能另写放宽版：用户 10001、只读根目录、丢弃全部能力、禁止提权、无宿主目录或 Docker socket、限额 tmpfs / CPU / 内存 / PID、现有 internal 网络、固定回环端口、固定入口及健康检查。环境仅包含审核的运行参数。
5. 初次还没有 MCP 应用镜像时，`mcp.image` 可用 `${MCP_IMAGE:-已审核的Python镜像摘要}` 作**未启动配置占位**；这个摘要必须与 `mcpPythonImage` 一致。不要手工启动此占位镜像。发布器允许 mcp 容器尚不存在，先构建真实应用镜像，再以受控 override 切换三个镜像。无须另外手工构建 MCP 应用。
6. 在维护窗口停止原 `liudaozhi` 用户的 `xian-oa-mcp-dev.service` 并禁止其自动重新占用 18767；保留可人工恢复的备份。不要同时运行旧服务与容器，不要让发布器自动杀进程。确认端口归属。保留外部 Nginx 路由。
7. 由用户安装本候选插件，再点击一次“发布 dev”。客户端要求服务端能力 `devMcpRelease: 2` 和 `deploymentMode: compose`，旧用户服务版或仅 OA 版不允许降级混发。

步骤 6 至首次成功期间 MCP 暂不可用。若首次发布失败，旧三组件历史没有 Compose MCP 镜像，不能声称可以自动联合回退；应先核对当前三个容器与数据库，再由管理员按备份恢复旧服务。数据库不会因恢复应用镜像而回退。

## 日常操作及失败处理

- 同提交生成三个镜像，再一次 Compose 更新 `api web mcp`；不更新数据库容器，不变更业务权限。只有三项健康、镜像身份和 MCP 标记都一致才记录联合成功。
- 发布确认说明 MCP 容器更换或重启会使内存令牌失效。成功后按实际容器身份及启动时间变化提示重连；结果未知时提示可能失效。插件不读、迁移或持久化令牌，不自动重放业务请求。
- 健康检查仅读取无凭据登录页；不能证明 OA 登录、RBAC 或 Agent 业务动作成功。启用后仍需重新连接并核对专用 MCP 会话，必要业务操作先获取明确授权。
- 超时、部分服务更新或连接中断保留不确定状态。先使用只读核对，不反复点发布，不自动回滚数据库或强行关闭未完成记录。
- 恢复必须有同提交、同摘要的三应用镜像及完整 MCP 配套信息；旧的两镜像或独立用户服务历史仍可查看，不作为 Compose 联合恢复目标。恢复应用不恢复已失效令牌，不保证旧程序兼容当前数据库。

## 本地验证与尚未验证

具体命令、计数及限制记录于 `LOCAL-VERIFICATION.md`。纯协议回归使用隔离 mock；本机容器 smoke 与真实服务器安装、完整应用发布、真实数据库/登录/Agent业务验收必须分别陈述。未经验证的层次不得标为已生效。
