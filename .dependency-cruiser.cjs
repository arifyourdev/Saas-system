/** Enforces the module rules from docs/architecture/02-system-architecture.md, section 2.3. */
module.exports = {
  forbidden: [
    {
      name: 'module-internals-are-private',
      comment: 'Use another module only through its index.ts.',
      severity: 'error',
      from: { path: '^apps/core/src/modules/([^/]+)/' },
      to: {
        path: '^apps/core/src/modules/([^/]+)/',
        pathNot: ['^apps/core/src/modules/$1/', '^apps/core/src/modules/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'platform-does-not-know-modules',
      severity: 'error',
      from: { path: '^apps/core/src/platform/' },
      to: { path: '^apps/core/src/modules/' },
    },
    {
      name: 'only-database-opens-connections',
      comment: 'Everything else receives a transaction, so tenant context cannot be forgotten.',
      severity: 'error',
      from: { path: '^apps/core/src/', pathNot: '^apps/core/src/platform/database/' },
      to: { path: 'node_modules/pg/' },
    },
    {
      name: 'modules-cannot-use-system-database',
      comment: 'SystemDb reaches across tenants. Only platform jobs may use it.',
      severity: 'error',
      from: { path: '^apps/core/src/modules/' },
      to: { path: '^apps/core/src/platform/database/system-db\\.ts$' },
    },
    {
      name: 'only-identity-reads-credentials',
      severity: 'error',
      from: { path: '^apps/core/src/modules/', pathNot: '^apps/core/src/modules/identity/' },
      to: { path: '^apps/core/src/platform/database/identity-db\\.ts$' },
    },
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'no-undeclared-dependency',
      severity: 'error',
      from: {},
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'apps/core/tsconfig.json' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'node', 'default'] },
  },
};
