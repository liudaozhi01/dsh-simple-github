const parameters = { type: 'object', properties: {}, additionalProperties: false };
const outputSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    ghAvailable: { type: 'boolean' },
    user: {
      oneOf: [
        { type: 'null' },
        { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
      ],
    },
  },
  required: ['ok', 'ghAvailable', 'user'],
  additionalProperties: false,
};

export function createGithubIdentityTool(service) {
  return {
    name: 'simple_github_identity',
    description: '只读核对 GitHub 协作插件当前登录姓名，返回 ok、ghAvailable、user.name；无法确认身份时 user 为 null，姓名为空时不以账号名替代。不修改登录状态或授予业务权限。',
    parameters,
    host: 'independent',
    timeoutMs: 40000,
    isConcurrencySafe: () => true,
    output: {
      schema: outputSchema,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
        throw new Error('身份查询不接受参数。');
      }
      try {
        const status = await service.route('status');
        return {
          ok: status.ok === true,
          ghAvailable: status.ghAvailable === true,
          user: status.user ? { name: typeof status.user.name === 'string' ? status.user.name : '' } : null,
        };
      } catch {
        // The status service can include diagnostics and credentials in an error.
        // Never publish them through this minimal identity-only tool.
        throw new Error('暂时无法读取 GitHub 协作登录身份。');
      }
    },
  };
}
