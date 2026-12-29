import { assemble, bindLauncher, type Ports } from '../../api/workspace.mjs';
import { enterpriseReadingPorts } from '../../api/enterprise-access.mjs';
import { bindGraphPublication } from './graph-publication-command.mjs';
import type { GraphPublicationInstallation } from './graph-publication.mjs';

export type EnterpriseWorkspacePorts = Partial<Ports> & {
  graphPublication?: Omit<GraphPublicationInstallation, 'root' | 'ports'>;
};

export function enterpriseWorkspacePorts(installation?: EnterpriseWorkspacePorts): Ports {
  const { graphPublication: _graph, ...ports } = installation ?? {};
  return { ...ports, ...enterpriseReadingPorts(ports), version: ports.version ?? 'kb-enterprise/1' };
}

/** Statically composed host adapters can extend the ordinary workspace ports. */
export function bindEnterpriseWorkspace(root: string, args: string[], ports?: EnterpriseWorkspacePorts) {
  if (args[0] === 'graph-publish') {
    const installed = ports?.graphPublication;
    return bindGraphPublication(root, args.slice(1), installed && { ...installed, ports: enterpriseWorkspacePorts(ports) });
  }
  const request = bindLauncher(root, args);
  if (!request || request.command !== 'ask' && !ports) return request;
  const composed = enterpriseWorkspacePorts(ports);
  return { ...request, run: (input?: string) => assemble(root, composed)(args, input) };
}
