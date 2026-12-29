import { runWorkspaceCli } from '../../cli/workspace-entry.mjs';
import { localReadingInstallation, readingRootVariable } from '../access/installation.mjs';
import { bindEnterpriseWorkspace, enterpriseWorkspacePorts, type EnterpriseWorkspacePorts } from './assembly.mjs';
import { bindGitReview } from './git-review-command.mjs';

type ConfigureWorkspace = (root: string, args: readonly string[]) => EnterpriseWorkspacePorts | undefined;

export function runEnterpriseWorkspace(configure?: ConfigureWorkspace) {
  runWorkspaceCli((root, args) => {
    const [command] = args;
    const site = configure?.(root, args);
    if (command === 'git-review') {
      return bindGitReview(root, args.slice(1), site && { ports: enterpriseWorkspacePorts(site) });
    }
    if (command !== 'ask' && command !== 'doctor') return bindEnterpriseWorkspace(root, args, site);
    const installed = localReadingInstallation(process.env[readingRootVariable]);
    if (command === 'ask') return bindEnterpriseWorkspace(root, args, site ? { ...installed.ports, ...site } : installed.ports);
    const request = bindEnterpriseWorkspace(root, args, site);
    if (!request) return;
    return {
      ...request,
      run: (input?: string) => ({
        ...request.run(input),
        enterprise: { reading: { status: installed.status, source: readingRootVariable,
          ...('mode' in installed ? { mode: installed.mode } : {}) },
        publication: site?.graphPublication ? { status: 'configured', mode: 'isolated-trial' } : 'unavailable' },
      }),
    };
  });
}

if (import.meta.main) runEnterpriseWorkspace();
