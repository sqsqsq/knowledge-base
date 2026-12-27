import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const checksum = value => createHash('sha256').update(value).digest('hex');
const text = value => typeof value === 'string' && value.trim() !== '';
const compose = (install, name) => import(pathToFileURL(join(resolve(install), 'kit', name)).href);
const allowedStatus = result => result.status === 'ok' || result.status === 'partial';

export function inDirectory(root, path, existing = true) {
  if (!text(path) || isAbsolute(path)) throw new Error('使用原应用目录内的相对文件名');
  const candidate = resolve(root, path);
  const full = existing ? realpathSync(candidate) : join(realpathSync(dirname(candidate)), relative(dirname(candidate), candidate));
  const location = relative(root, full);
  if (!location || location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) {
    throw new Error('实物超出原应用允许的目录');
  }
  return { full, location };
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export function saveJson(path, value) {
  const temporary = path + '.next';
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n');
  renameSync(temporary, path);
}

function custody(response) {
  return { stage: response.check?.observed?.stage, observed: response.check?.observed?.where,
    status: response.status, snapshot: response.snapshot, usable: response.check?.usable === true,
    gaps: response.gaps, lost: response.check?.lost, changed: response.check?.changed,
    review: response.check?.review, reopen: response.check?.reopen, handoff: response.check?.handoff };
}

// The original application supplies authorize from its authenticated session and formal task store.
export async function openSuite({ installation, workspace, authorize, provider }) {
  const root = realpathSync(workspace);
  const storage = join(root, '.suite-tasks');
  mkdirSync(storage, { recursive: true });
  const privateStorage = inDirectory(root, relative(root, storage)).full;
  const api = await compose(installation, 'api/access.mjs');
  if (api.negotiate({ providerV: 2, consume: 'kb.consume/2' }).status !== 'ok') throw new Error('安装包缺少专业消费协议');
  const read = provider ?? api.installationV2(installation);

  function taskContext(id, action) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(id)) throw new Error('任务编号无效');
    const policy = authorize(id, action);
    if (!policy || !text(policy.reader) || !text(policy.target) || !text(policy.goal) || !policy.allowed?.includes(action)) {
      return { denied: { status: 'denied', findings: [], gaps: [] } };
    }
    const file = join(privateStorage, id + '.json');
    const saved = readJson(file);
    if (saved && (saved.target !== policy.target || saved.goal !== policy.goal)) {
      return { denied: { status: 'denied', findings: [], gaps: [] } };
    }
    const state = saved ?? { id, target: policy.target, goal: policy.goal, trace: [] };
    if (state.registration && policy.items !== undefined) {
      state.registration = { ...state.registration, items: policy.items };
    }
    const { reader, at, eventAt, scope = [], changes = [], decisions, formal, points, values, canAsk } = policy;
    const send = () => { throw new Error('专业任务需要定向提供方'); };
    const binding = { task: id, at, scope, changes, decisions, formal, points, canAsk, readerScope: reader,
      registration: action === 'prepare' ? undefined : state.registration,
      checkpoint: action === 'prepare' ? state.checkpoint : undefined,
      replies: action === 'prepare' ? [state.displayed, policy.selection].filter(Boolean) : undefined };
    send.binding = (target, task) => target === policy.target && task === id ? binding : undefined;
    const invoke = api.assemble(send, read);
    const request = { v: 'kb.consume/2', requestId: id + '-' + action, target: state.target, task: id,
      goal: state.goal, scope, changes, values, eventAt };
    return { file, state, policy, binding, run: extra => invoke({ ...request, ...extra }) };
  }

  function actualPath(id, digest) {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('实物核对值无效');
    return join('.suite-tasks', id + '-' + digest + '.actual');
  }

  function retain(context, receipt, actual, bytes) {
    const { state, file } = context;
    const location = actualPath(state.id, receipt.digest);
    const stored = inDirectory(root, location, false).full;
    try {
      writeFileSync(stored, bytes, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST' || checksum(readFileSync(inDirectory(root, location).full)) !== receipt.digest) throw error;
    }
    state.actuals = { ...state.actuals, [receipt.stage]: { ...receipt, purpose: actual.purpose } };
    saveJson(file, state);
  }

  function traceBinding(context) {
    const { policy, state, binding } = context;
    if (!Array.isArray(policy.handoffHistory)) return;
    const retained = new Map(['input', 'artifact', 'delivery'].flatMap(stage =>
      policy.handoffHistory.includes(stage) && state.actuals?.[stage] ? [[stage, state.actuals[stage]]] : []));
    binding.actuals.push(...retained.values());
    binding.reviews = [...retained.values()].flatMap(row => policy.review?.({ ...row, action: 'receive' }) ?? []);
    binding.readActual = stage => {
      const receipt = retained.get(stage);
      if (!receipt) return;
      try {
        const bytes = readFileSync(inDirectory(root, actualPath(state.id, receipt.digest)).full);
        if (checksum(bytes) !== receipt.digest) return;
        return { revision: receipt.revision, purpose: receipt.purpose,
          content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
      } catch (error) {
        if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) return;
        throw error;
      }
    };
  }

  function prepare(id) {
    const context = taskContext(id, 'prepare');
    if (context.denied) return context.denied;
    const { state, file, run } = context;
    const response = run({ op: 'prepare' });
    if (!allowedStatus(response) || !response.registration) return response;
    state.checkpoint = response.investigation.checkpoint;
    // A bounded or unfinished refresh keeps the last usable independent registration for later readback.
    if (!state.registration || response.status === 'ok') {
      state.registration = { ...response.registration, items: context.policy.items ?? state.registration?.items ?? [] };
    }
    state.trace.push({ phase: 'prepare', snapshot: response.snapshot, status: response.status,
      refs: response.registration.rules.map(rule => rule.ref), gaps: response.gaps });
    if (response.investigation.receipts.some(receipt => receipt.kind === 'displayed')) state.displayed = undefined;
    saveJson(file, state);
    return response;
  }

  async function display(id, show) {
    const prepared = prepare(id);
    const question = prepared.investigation?.next.find(action => action.kind === 'question');
    if (!question) return prepared;
    const where = await show(question.reason);
    if (!text(where)) return prepared;
    const fresh = taskContext(id, 'prepare');
    if (fresh.denied) return fresh.denied;
    fresh.state.displayed = { ...question.step, action: question.id, kind: 'displayed', value: where };
    saveJson(fresh.file, fresh.state);
    return prepare(id);
  }

  function verify(id, path, action, stage) {
    const context = taskContext(id, action);
    if (context.denied) return { response: context.denied };
    const { full, location } = inDirectory(root, path);
    const bytes = readFileSync(full);
    const digest = checksum(bytes);
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const { policy, binding, state, file, run } = context;
    const revision = digest;
    const actual = { revision, content, purpose: policy.purpose ?? 'requirement' };
    binding.actuals = [{ stage, revision, digest, author: policy.author, where: location }];
    binding.review = policy.review?.({ action, stage, location, revision, digest });
    binding.canReview = typeof policy.review === 'function';
    if (stage === 'receive') traceBinding(context);
    const response = run(stage === 'receive' ? { op: 'receive', actual } : { op: 'verify', stage, actual });
    if (allowedStatus(response)) {
      state.trace.push({ phase: action, digest, ...custody(response) });
      saveJson(file, state);
    }
    if (response.check?.observed && binding.actuals[0] && (action === 'submit' || action === 'receive')) {
      retain(context, binding.actuals[0], actual, bytes);
    }
    return { response, bytes, content, location, receipt: binding.actuals[0], actual, context };
  }

  async function draft(id, path, writeDraft) {
    const prepared = prepare(id);
    if (!allowedStatus(prepared)) return { prepared };
    const observed = verify(id, path, 'draft', 'input');
    if (!observed.response.check?.usable) return { prepared, input: observed.response, status: 'draft_only' };
    const result = await writeDraft(observed.content);
    const fresh = taskContext(id, 'draft');
    if (!fresh.denied) retain(fresh, observed.receipt, observed.actual, observed.bytes);
    return { prepared, input: observed.response, status: 'drafted', draft: result };
  }

  function deliver(id, path, output) {
    const observed = verify(id, path, 'deliver', 'artifact');
    if (!observed.response.check?.usable) return { check: observed.response, status: 'draft_only' };
    const { full, location } = inDirectory(root, output, false);
    writeFileSync(full, observed.bytes, { flag: 'wx' });
    const bytes = readFileSync(full);
    if (checksum(bytes) === observed.receipt.digest) {
      const { context, receipt, actual } = observed;
      if (!context.state.actuals?.artifact) retain(context, receipt, actual, observed.bytes);
      retain(context, { ...receipt, stage: 'delivery', where: location }, actual, bytes);
    }
    return { check: observed.response, status: 'delivered', location };
  }

  return { prepare, display, draft,
    submit: (id, path) => verify(id, path, 'submit', 'artifact').response,
    deliver, receive: (id, path) => verify(id, path, 'receive', 'receive').response };
}
