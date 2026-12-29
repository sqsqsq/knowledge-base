import { assemble, bindLauncher, type Ports } from '../../api/workspace.mjs';
import { enterpriseReadingPorts } from '../../api/enterprise-access.mjs';

/** Statically composed host adapters can extend the ordinary workspace ports. */
export function bindEnterpriseWorkspace(root: string, args: string[], ports?: Partial<Ports>) {
  const request = bindLauncher(root, args);
  if (!request || request.command !== 'ask' && !ports) return request;
  const reading = enterpriseReadingPorts(ports);
  const composed = { ...ports, ...reading, version: ports?.version ?? 'kb-enterprise/1' };
  return { ...request, run: (input?: string) => assemble(root, composed)(args, input) };
}
