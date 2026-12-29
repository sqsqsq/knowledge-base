import { parseArgs } from 'node:util';
import { assembleGraphPublication, type GraphPublicationInstallation } from './graph-publication.mjs';
import { Problem } from '../../shared/values.mjs';
import { object } from '../../knowledge/model/semantics.mjs';

const actions = ['preview', 'publish', 'verify', 'activate', 'reconcile', 'retry', 'rollback', 'resume', 'withdraw', 'restore', 'doctor'] as const;
const usage = 'kb.cmd graph-publish <' + actions.join('|') + '> --request-file -';
type Action = typeof actions[number];

function request(action: Action, input: string | undefined) {
  let value: unknown;
  try { value = JSON.parse(input ?? '{}'); } catch { throw new Problem('invalid_arguments', '发布请求须为 UTF-8 JSON'); }
  if (!object(value)) throw new Problem('invalid_arguments', '发布请求须为对象');
  const text = (item: unknown) => typeof item === 'string' && !!item.trim() && item.length <= 512;
  const strings = (item: unknown) => Array.isArray(item) && item.length <= 256 && item.every(text);
  const required = (names: string[], optional: string[] = []) =>
    Object.keys(value).every(name => names.includes(name) || optional.includes(name)) &&
    names.every(name => name === 'objects' ? strings(value[name]) && (value[name] as string[]).length > 0 : text(value[name])) &&
    optional.every(name => value[name] === undefined || (name === 'items' ? strings(value[name]) : text(value[name])));
  const valid = action === 'preview' || action === 'publish' ? required(['task', 'preparation'], ['items', 'revision']) :
    action === 'verify' ? required([], ['manifest', 'revision', 'items']) && (!!value.manifest || !!value.revision) :
    action === 'activate' || action === 'reconcile' || action === 'retry' ? required(['manifest', 'group']) :
    action === 'withdraw' ? required(['objects']) :
    action === 'restore' ? required(['revision', 'objects']) :
    action === 'rollback' || action === 'resume' ? required(['revision']) : required([]);
  if (!valid) throw new Problem('invalid_arguments', '发布任务只能提供相应操作的原回执或正式修订');
  return value as { task: string; preparation: string; revision: string; items: string[]; manifest: string; group: string; objects: string[] };
}

export function bindGraphPublication(root: string, args: string[], installation?: Omit<GraphPublicationInstallation, 'root'>) {
  const selection = { command: 'graph-publish', useCheck: false, handoff: undefined };
  if (args.length === 1 && ['-h', '--help'].includes(args[0]!)) {
    return { ...selection, file: undefined, requestFile: undefined, run: () => ({ result: 'ok', usage }) };
  }
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { 'request-file': { type: 'string' }, json: { type: 'boolean' } } });
  const action = positionals[0] as Action;
  const file = values['request-file'];
  if (positionals.length !== 1 || !actions.includes(action) || !file?.trim()) {
    return { ...selection, file: undefined, requestFile: undefined, run: () => ({ result: 'invalid_arguments', usage }) };
  }
  return { ...selection, file, requestFile: file, run(input?: string) {
    if (!installation) throw new Problem('unavailable', '尚未接入受信的隔离图发布安装');
    const data = request(action, input);
    const graph = assembleGraphPublication({ ...installation, root });
    try {
      switch (action) {
        case 'doctor': return { result: 'ok', capabilities: graph.capabilities, health: graph.health() };
        case 'publish':
        case 'preview': return graph.publish(data.task, data.preparation, { revision: data.revision, items: data.items, preview: action === 'preview' });
        case 'verify': return graph.verify(data);
        case 'activate': return graph.activate(data.manifest, data.group);
        case 'reconcile': return graph.reconcile(data.manifest, data.group);
        case 'retry': return graph.retry(data.manifest, data.group);
        case 'rollback': return graph.rollback(data.revision);
        case 'resume': return graph.resume(data.revision);
        case 'withdraw': return graph.withdraw(data.objects);
        case 'restore': return graph.restore(data.revision, data.objects);
      }
    } finally { graph.close(); }
  } };
}
