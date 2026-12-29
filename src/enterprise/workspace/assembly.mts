import { assemble, bindLauncher, type Ports } from '../../api/workspace.mjs';
import { enterpriseReadingPorts } from '../../api/enterprise-access.mjs';

export function enterpriseWorkspacePorts(ports?: Partial<Ports>): Ports {
  return { ...ports, ...enterpriseReadingPorts(ports), version: ports?.version ?? 'kb-enterprise/1' };
}

/** Statically composed host adapters can extend the ordinary workspace ports. */
export function bindEnterpriseWorkspace(root: string, args: string[], ports?: Partial<Ports>) {
  const request = bindLauncher(root, args);
  if (!request || request.command !== 'ask' && !ports) return request;
  const composed = enterpriseWorkspacePorts(ports);
  return { ...request, run: (input?: string) => assemble(root, composed)(args, input) };
}
