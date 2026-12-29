import { runWorkspaceCli } from '../../cli/workspace-entry.mjs';
import { localReadingInstallation, readingRootVariable } from '../access/installation.mjs';
import { bindEnterpriseWorkspace } from './assembly.mjs';
import { bindGitReview } from './git-review-command.mjs';

runWorkspaceCli((root, args) => {
  const [command] = args;
  if (command === 'git-review') return bindGitReview(root, args.slice(1));
  if (command !== 'ask' && command !== 'doctor') return bindEnterpriseWorkspace(root, args);
  const installed = localReadingInstallation(process.env[readingRootVariable]);
  if (command === 'ask') return bindEnterpriseWorkspace(root, args, installed.ports);
  const request = bindEnterpriseWorkspace(root, args);
  if (!request) return;
  return {
    ...request,
    run: (input?: string) => ({
      ...request.run(input),
      enterprise: { reading: { status: installed.status, source: readingRootVariable,
        ...('mode' in installed ? { mode: installed.mode } : {}) }, publication: 'unavailable' },
    }),
  };
});
