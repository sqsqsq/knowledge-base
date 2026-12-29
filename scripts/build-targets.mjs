const targets = new Map([
  ['standard/workspace', { project: 'tsconfig.json', entry: 'cli/kb', output: 'workspace', archive: 'kb-workspace.zip' }],
  ['standard/access', { project: 'tsconfig.access.json', entry: 'cli/kb-access', output: 'access', archive: 'kb-access.zip' }],
  ['enterprise/workspace', {
    project: 'tsconfig.enterprise-workspace.json', entry: 'enterprise/workspace/entry',
    output: 'enterprise-workspace', archive: 'kb-enterprise-workspace.zip',
  }],
  ['enterprise/access', {
    project: 'tsconfig.enterprise-access.json', entry: 'enterprise/access/entry',
    output: 'enterprise-access', archive: 'kb-enterprise-access.zip',
  }],
]);

export function buildTarget({ edition, role }) {
  const target = targets.get(edition + '/' + role);
  if (!target) throw new Error('Unknown build target. Expected standard or enterprise, and workspace or access.');
  return { edition, role, ...target };
}

export const buildProjects = Object.freeze([...targets.values()].map(target => target.project));
