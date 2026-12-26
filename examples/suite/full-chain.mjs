import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { composeReading } from '../enterprise-reading/serve.mjs';
import { preciseReadback } from '../enterprise-reading/readback.mjs';
import { checksum, openSuite } from './host.mjs';
import { openLearning } from './learning.mjs';

const target = 'equipment';
const audience = 'trial';
const namespace = 'synthetic-equipment';
const cap = 'capability.issue';
const application = 'object.application';
const kiosk = 'scenario.kiosk';
const window = 'scenario.window';
const scope = '东部设备领用';
const when = { region: '东部' };
const effective = { from: '2026-09-01', until: '2027-01-01' };
const day = '2026-12-05';
const goal = '设备领用新增一种办理方式';
const point = { stage: '核验', zone: 'Asia/Shanghai', time_basis: '业务日' };
const documents = [
  { id: 'shared', path: '资格.md', text: '每种领用方式均先核对领用资格。', event: '资格核对', controls: cap, uses: [window, kiosk] },
  { id: 'kiosk', path: '柜机.md', text: '柜机办理时扫描取件码。', event: '扫码', controls: application, uses: [kiosk] },
];
const load = (installed, name) => import(pathToFileURL(join(installed, 'kit', name + '.mjs')).href);
const json = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const status = result => result.result ?? result.status;

function auditReview(task, submissions, review, proposal, reviewReturnsOnly) {
  const awaiting = '候选待核实，尚未验证规则覆盖范围';
  const different = '两份清单有差异';
  const scanned = new Map(task.inventory.map(row => [row.id, row.kind]));
  const summarize = result => ({ result: result.result, gaps: result.gaps,
    difference: result.checks.inventory.diff, counts: result.checks.grid.counts });
  const perSubmission = submissions.map(({ file, response }) => ({ file, ...summarize(response) }));
  const checked = summarize(review);
  const prepared = { result: proposal.result, gaps: proposal.gaps };
  // The synthetic reviewer recognizes this specific incomplete read: the scripted reader supplied events only.
  const understood = [...perSubmission, checked].every(({ difference, counts }) =>
    difference?.onlyScan.length && difference.onlyScan.every(id => ['entry', 'exit'].includes(scanned.get(id))) &&
    difference.onlyRead.length && difference.onlyRead.every(id => id === 'event' || id.endsWith('/event')) &&
    !difference.changed.length && !counts.conflict && !counts.unchecked && !counts.unexplained);
  const stages = [...perSubmission.map(({ file, gaps }) => ({ stage: 'submit', file, gaps })),
    { stage: 'review', gaps: checked.gaps }, { stage: 'prepare', gaps: prepared.gaps }];
  const matters = stages.flatMap(({ stage, file, gaps }) => gaps.map(gap => {
    const recognized = understood && (gap === different || stage === 'submit' && gap === awaiting);
    const handling = reviewReturnsOnly && recognized ? {
      reviewer: '合成评审责任方',
      decision: gap === awaiting ? '转入合成评审，覆盖仍待核实' : '保留清单差异，限范围采纳',
      basis: gap === awaiting ? '按 W 审查结果继续核对原位材料，提交回执不证明覆盖完整' :
        '通读只登记了事件，扫描另登记入口和出口。评审对照原位材料与返回文字，未补写独立通读结果',
      boundary: '合入完整候选作观察，仅批准并发布返回文字。状态、消息和完整清单覆盖均不在本次批准内',
    } : undefined;
    return { stage, ...(file ? { file } : {}), gap, handling };
  }));
  const unhandled = matters.filter(row => !row.handling);
  return { submissions: perSubmission, review: checked, prepare: prepared, matters, unhandled,
    disposition: unhandled.length ? 'blocked' : 'returns-only',
    unverified: ['状态是否变化', '是否发送消息', '规则清单完整性'] };
}

export async function buildChain(workspace, destination, { reviewReturnsOnly = true } = {}) {
  const { parse } = await import('yaml');
  const app = await load(workspace, 'api/workspace');
  const w = workspace;
  for (const entry of ['kb.workspace.json', '.kb']) if (lstatSync(join(w, entry), { throwIfNoEntry: false })) {
    throw new Error('The sample requires a freshly unpacked disposable workspace');
  }
  const [k, s, hooks, exchange, posted, precise] = ['formal-K', 'source', 'hooks', 'exchange', 'posted', 'managed-exact']
    .map(name => join(destination, name));
  for (const dir of [k, s, hooks, exchange, posted, precise]) mkdirSync(dir);
  const kb = join(k, 'kb');
  mkdirSync(kb);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
  const git = (...args) => execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Synthetic Reviewer', '-c', 'user.email=review@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: k, env, encoding: 'utf8' }).trimEnd();
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  const writeRecord = (path, row) => writeFileSync(join(k, path), '---\n' + JSON.stringify(row) + '\n---\n');
  const addRecord = row => writeRecord('kb/' + row.id + '.md', { evidence: [], ...row });
  function commit(message) {
    git('add', '--', 'kb');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  const register = 'proof.entry';
  addRecord({ id: register, type: 'Evidence', name: '领用入口登记', location: '合成登记册第 1 项' });
  addRecord({ id: cap, type: 'Capability', name: '设备领用', aliases: ['领用'], evidence: [register] });
  addRecord({ id: application, type: 'BusinessObject', name: '领用申请', evidence: [register] });
  for (const [id, name] of [[window, '窗口领用'], [kiosk, '自助柜领用']]) {
    addRecord({ id, type: 'Scenario', name, evidence: [register],
      links: [{ id: 'entry', rel: 'uses', to: cap, kind: 'observation', scope, evidence: [register] }] });
  }
  const baseline = commit('Synthetic shared definitions only');
  for (const document of documents) writeFileSync(join(s, document.path), '# ' + scope + '\n\n' + document.text + '\n');
  const knowledge = { id: target, root: k, ref: 'refs/heads/main' };
  const work = app.assemble(w, { version: 'chain-source' });
  assert.equal(status(work(['init','--config-file','-','--apply'], JSON.stringify({ format: 1, knowledge,
    sources: [{ id: 'materials', kind: 'directory', root: s }] }))), 'applied');
  const task = work(['build','--source','materials','--goal-file','-'], goal);
  assert.ok(task.task && task.inventory?.length);
  assert.throws(() => work(['read', task.task, '--item', task.items[0].item, '--source', 'ungranted',
    '--path', documents[0].path]), error => error.result === 'out_of_scope');
  const observations = [];
  const submissions = [];
  for (const file of documents) {
    const exit = task.inventory.find(row => row.kind === 'exit' && row.path === file.path);
    const item = task.items.find(row => row.rows.includes(exit.id));
    const proof = work(['read', task.task, '--item', item.item, '--source', 'materials', '--path', file.path, '--independent']);
    assert.ok(proof.evidence && proof.content?.includes(file.text));
    const candidate = { form: 'rule', subject: file.event, kind: 'observation', scope, text: file.text, evidence: exit.evidence,
      detail: { controls: file.controls, applies_to: file.uses, stateless: '候选只覆盖文档所述返回', branches: [{ id: file.id, exit: exit.id,
        when, event: file.event, effect: { state: 'unchanged', returns: file.text, sends: [] }, evidence: exit.evidence }] } };
    const submission = work(['submit', task.task, '--item', item.item, '--file', '-'], JSON.stringify({ workspace: task.workspace,
      task: task.task, item: item.item, input: proof.input, revision: 0, claims: [candidate],
      inventory: [{ id: 'event', kind: 'event', by: 'read', name: file.event, on: file.controls,
        conditions: { region: { named: [when.region] } }, evidence: [proof.evidence] }] }));
    assert.notEqual(submission.revision, null);
    observations.push({ input: file.path, location: proof.path, evidence: proof.evidence, revision: submission.revision });
    submissions.push({ file: file.path, response: submission });
  }
  const review = work(['review', task.task]);
  const candidates = review.changes.added.filter(row => row.after.type === 'BusinessRule');
  assert.equal(candidates.length, documents.length);
  const proposal = work(['prepare', task.task]);
  assert.equal(proposal.result, 'prepared');
  const productionReview = auditReview(task, submissions, review, proposal, reviewReturnsOnly);
  if (productionReview.unhandled.length) {
    json(join(exchange,'trace.json'),{ task: task.task, baseline, observations, productionReview });
    throw new Error('Unresolved W review gaps; no Git patch applied');
  }
  git('apply','--check',join(w,proposal.patch));
  git('apply',join(w,proposal.patch));
  const adopted = commit('Synthetic reviewer accepts W observations');
  assert.equal(work(['status',task.task]).adoption.result,'visible');

  function parseRecord(content) {
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
    assert.ok(match, 'Expected a formal record');
    return { record: parse(match[1]), body: content.slice(match[0].length) };
  }
  const approvals = candidates.map(({ path, after }) => {
    const realPath = path.replaceAll('\\','/');
    const { record } = parseRecord(git('show', adopted + ':' + realPath) + '\n');
    assert.equal(record.id, after.id);
    const [claim] = record.claims;
    assert.ok(!claim.approval && !record.approval);
    const originalEvidence = [...claim.evidence];
    assert.ok(originalEvidence.length);
    const source = documents.find(file => file.event === claim.event);
    assert.equal(claim.effect.returns, source.text);
    const approvalWindow = { ...effective, ...(source.id === 'shared' ? { until: '2028-01-01' } : {}) };
    const authority = 'decision.' + source.id;
    const evidence = 'proof.approval.' + source.id;
    addRecord({ id: evidence, type: 'Evidence', name: '合成独立批准记录', location: '合成评审台账/' + source.id });
    addRecord({ id: authority, type: 'Decision', name: '批准实际入口返回', status: 'approved',
      authority: '合成登记责任方', scope, applies_to: source.uses, ...approvalWindow,
      authorizes: [record.id + '/' + claim.id + '@1'], slots: ['returns'], evidence: [evidence] });
    const requirement = { ...claim, rev: 1, kind: 'requirement',
      effect: { returns: claim.effect.returns }, valid: approvalWindow, approval: { authority, scope, from: approvalWindow.from } };
    writeRecord(realPath, { ...record, ...point, format: 'kb.record/2', claims: [requirement],
      stateless: '合成决定只限定该作用点的返回，不裁定状态或消息' });
    return { source: source.id, rule: record.id + '/' + claim.id, evidence: originalEvidence, authority, uses: source.uses };
  });
  const approved = commit('Synthetic decision authority approves only the observed return slot');

  const api = await load(workspace, 'api/access');
  const { assemble: verifyFragments } = await load(workspace, 'access/fragments');
  const ledger = app.publicationLedger(w);
  const ledgerId = JSON.stringify([target,audience]);
  const catalog = new Map();
  const releasable = new Set([approved]);
  const candidatesForReview = new Set();
  let readable = false;
  let knownAt;
  const platformKey = page => checksum(JSON.stringify([page.object,page.version,page.digest]));
  const readPosted = page => {
    try { return JSON.parse(readFileSync(join(posted, platformKey(page) + '.json'),'utf8')); } catch { return []; }
  };
  const matches = request => request.target === target && request.audience === audience;
  const file = snapshot => join(precise,snapshot + '.json');
  const readback = preciseReadback({ file, open:api.openProjectionFiles, assemble:verifyFragments, fetch:readPosted,
    catalog, available:() => readable,
    project: draft => app.projectPublished(draft.view,{ namespace, lineage: target, semanticVersion: 'kb.reading/1',
      knownAt, policy: 'synthetic-approved' },(id, selected) => {
      const path = 'kb/' + id + '.md';
      const content = git('show', selected + ':' + path) + '\n';
      return { ...parseRecord(content), content, origin: { namespace, revision: selected, path,
        blob: git('rev-parse', selected + ':' + path) }, visible: true };
    }, [], draft.withdrawn),
  });
  const port = { id: target, audience, mode: 'copy',
    authorize: request => matches(request) && (request.action === 'verify' ? candidatesForReview.has(request.manifest) :
      ['publish','preview','activate'].includes(request.action) && releasable.has(request.revision)),
    authorizeRead: matches,
    send(delivery) {
      for (const [key, pieces] of Map.groupBy(delivery.pieces,platformKey)) json(join(posted, key + '.json'), pieces);
      return { id: delivery.id, status: 'accepted' };
    },
    fetch: readPosted, search: () => [], ...readback,
  };
  const publication = { target: name => name === target ? port : undefined, ledger };
  const writer = app.assemble(w, { version: 'chain-source', publication });
  const currentBinding = () => app.bindPublished(publication,target,{ tenant: 'synthetic', reader: 'suite-reader' },
    pin => catalog.get(pin.snapshot)?.view);
  const publicationTrace = [];
  const bindings = [];
  function publish(revision, at) {
    knownAt = at;
    readable = false;
    const previous = currentBinding();
    const sent = writer(['publish','--target',target,'--revision',revision]);
    assert.ok(sent.manifest && sent.groups.length,JSON.stringify(sent));
    candidatesForReview.add(sent.manifest);
    const verify = () => writer(['verify','--target',target,'--manifest',sent.manifest]);
    assert.deepEqual(currentBinding(), previous);
    const unready = verify();
    assert.equal(unready.result,'unverified');
    assert.deepEqual(currentBinding(), previous);

    readable = true;
    const checked = verify();
    assert.equal(checked.result,'verified',JSON.stringify(checked));
    assert.ok(checked.groups.every(row => row.observation.exact === 'visible' && row.observation.exactProof));
    assert.deepEqual(currentBinding(), previous);

    readable = false;
    assert.throws(() => app.activate(publication,target,sent.manifest,sent.groups[0].group),
      error => error.result === 'stale_input');
    assert.deepEqual(currentBinding(), previous);
    readable = true;
    for (const row of sent.groups) app.activate(publication,target,sent.manifest,row.group);
    const binding = currentBinding();
    assert.ok(binding?.current && binding.current !== previous?.current);
    const view = binding.views.find(row => row.snapshot === binding.current);
    assert.equal(view?.commitment,'independent');
    assert.equal(view.exact,'verified');
    for (const retained of binding.views) {
      const destination = join(exchange,retained.snapshot + '.json');
      if (!lstatSync(destination,{ throwIfNoEntry:false })) copyFileSync(file(retained.snapshot),destination);
    }
    const recorded = ledger.read(ledgerId, { manifests: 'headers', candidates: 'none', activatedReadbacks: true });
    const observation = recorded.activatedReadbacks.find(row => row.snapshot === view.snapshot)?.observation;
    assert.equal(observation?.projectionSnapshot,view.snapshot);
    assert.equal(observation.exact,'visible');
    assert.equal(observation.exactProof,catalog.get(view.snapshot).digest);
    publicationTrace.push({ revision, candidate: sent.manifest, beforeReadback: unready.result,
      readback: checked.result, commitment: view.commitment, candidateUnbound: true, finalReadbackBlocked: true,
      candidateReadbacks: checked.groups.map(({ group, observation }) =>
        ({ group, snapshot: observation.projectionSnapshot, proof: observation.exactProof })),
      exactProof: observation.exactProof, active: view.snapshot });
    bindings.push(binding);
    return view;
  }
  const first = publish(approved, '2026-12-01T00:00:00Z');
  const amended = 'proof.approval.kiosk';
  const originalProof = parseRecord(git('show', approved + ':kb/' + amended + '.md') + '\n').record;
  writeRecord('kb/' + amended + '.md', {...originalProof, location: '合成评审台账/柜机追加依据'});
  const revised = commit('Synthetic reviewer supplements the accepted kiosk proof');
  releasable.add(revised);
  const next = publish(revised,'2026-12-03T00:00:00Z');
  json(join(exchange,'trace.json'),{ task: task.task, baseline, observations, productionReview, adoption: adopted, approved, revised,
    approvals, publication: publicationTrace });
  json(join(exchange,'authorized-views.json'),bindings);
  return { w,k,s,exchange,precise,first,next,approved,revised,preparationGaps: proposal.gaps };
}

export async function readChain(access, destination) {
  const exchange = join(destination,'exchange');
  const home = join(destination,'suite');
  const personal = join(destination,'personal');
  mkdirSync(home);
  mkdirSync(personal);
  const trace = JSON.parse(readFileSync(join(exchange,'trace.json'),'utf8'));
  const api = await load(access,'api/access');
  assert.equal(api.negotiate({ providerV: 2, consume: 'kb.consume/2' }).status,'ok');
  assert.equal(api.negotiate({ providerV: 1, consume: 'kb.consume/1' }).status,'ok');
  const manifests = trace.publication.map(row => row.active);
  const bindings = JSON.parse(readFileSync(join(exchange,'authorized-views.json'),'utf8'));
  const files = [...new Set(bindings.flatMap(binding => binding.views.map(view => view.snapshot + '.json')))];
  const catalogs = api.openProjectionFiles(files.map(file => join(exchange,file)));
  const settings = join(home,'binding.json');
  const key = randomBytes(32).toString('hex');
  function setCurrent(current, withdrawn = []) {
    const binding = bindings.find(row => row.current === current);
    assert.ok(binding?.views.some(view => view.snapshot === current && view.exact === 'verified'));
    json(settings,{ key, files: [], reader: { ...binding,
      withdrawn: [...new Set([...binding.withdrawn ?? [], ...withdrawn])] } });
  }
  setCurrent(manifests[0]);
  const { v2 } = await composeReading(join(access,'kit'),settings,catalogs);
  const signals = [];
  const sendV2 = request => {
    signals.push({ op: request.op, snapshot: request.snapshot, requested: request.requestedSnapshot });
    return v2(request);
  };
  const ask = api.assemble(() => { throw new Error('Legacy v1 has no configured path for this installation'); },sendV2);
  const query = { v: 'kb.consume/2', requestId: 'question', target, op: 'prepare', purpose: 'explain', goal,
    scope: [], changes: [], values: when, eventAt: day };
  const natural = ask(query);
  assert.equal(natural.snapshot,manifests[0]);
  assert.deepEqual(natural.registration.rules.map(row=>row.event).sort(), documents.map(row=>row.event).sort());
  assert.equal(ask({ ...query, target: 'ungranted' }).status,'denied');

  const changes = [{ kind: '入口', item: '自助领用', from: '原入口', to: '增加自助柜方式' }];
  let policy = { target, goal, reader: 'designer', author: 'fixture-author', at: day, canAsk: true,
    allowed: ['prepare','draft','submit','deliver','receive'], changes, values: when };
  const open = () => openSuite({ installation: access, workspace: home, authorize: () => policy, provider: sendV2 });
  const host = await open();
  const taskId = 'design';
  const prompted = host.prepare(taskId);
  const intent = prompted.investigation.next.find(action=>action.kind==='question');
  assert.ok(intent,JSON.stringify(prompted.gaps));
  await host.display(taskId, question => {
    assert.match(question,/用途/);
    writeFileSync(join(home,'displayed.txt'),question);
    return 'displayed.txt';
  });
  const selectedScope = prompted.registration.scope.map(row=>({ ...row, state: row.use === kiosk ? '包含' : '不包含',
    reason: '原应用确认仅自助柜', decision: 'selection/' + row.use }));
  policy = { ...policy, scope: selectedScope, decisions: selectedScope.map(row=>({ id: row.decision, item: row.use, scope: row.use,
    choice: row.state, authority: '合成套件负责人', kind: 'approved', from: effective.from })),
    selection: { ...intent.step, action: intent.id, kind: 'choice', value: '仅自助柜' } };
  const selected = host.prepare(taskId);
  assert.ok(selected.investigation.receipts.some(row=>row.kind==='choice' && row.state==='accepted'));
  delete policy.selection;
  // The scripted author uses the same synthetic source texts and accepted identities.
  // Its input and copies are checked against the live investigation, not filled from its required rows.
  const statements = documents.map(file => {
    const approval = trace.approvals.find(row=>row.source === file.id);
    const ref = trace.approved + '/' + approval.rule + '@1';
    return { id: file.id, ref, where: '设计/' + file.event, use: kiosk, purpose: 'requirement',
      conditions: { all: [when, { event: file.event, ...point, use: [...file.uses].sort() }] },
      disposition: 'use', reason: '合成作者按原位材料声称实际返回',
      results: [{ slot: 'returns', value: file.text, basis: [ref] }] };
  });
  const draft = (name, lines) => {
    json(join(home,name), { knowledge: { target, snapshot: manifests[0] }, scope: selectedScope, changes, items: [], statements: lines });
    return name;
  };
  const omitted = draft('missing-input.json',statements.slice(0,1));
  const blocked = await host.draft(taskId,omitted,() => assert.fail('missing input crossed the draft gate'));
  assert.equal(blocked.status,'draft_only');
  assert.ok(blocked.input.check.lost.some(row=>row.where.includes(trace.approvals.find(row=>row.source==='kiosk').rule)));
  const input = draft('actual-input.json',statements);
  const authored = await host.draft(taskId,input,text => {
    assert.equal(text,readFileSync(join(home,input),'utf8'));
    return draft('author-copy.json',statements);
  });
  assert.equal(authored.status,'drafted',JSON.stringify(authored.input?.check));
  assert.equal(host.submit(taskId,authored.draft).check.usable,true);
  assert.equal(host.deliver(taskId,omitted,'rejected-out.json').status,'draft_only');
  const delivery = host.deliver(taskId,authored.draft,'actual-delivery.json');
  assert.equal(delivery.status,'delivered');
  policy = { ...policy, reader: 'software-reviewer' };
  const receiver = await open();
  const received = receiver.receive(taskId,'actual-delivery.json');
  assert.equal(received.check.usable,true);
  const lostReceipt = receiver.receive(taskId,draft('missing-receipt.json',statements.slice(1)));
  assert.ok(lostReceipt.check.lost.length);

  let learner = { target, reader: 'learner', at: day, personalStorage: true };
  const study = await openLearning({ installation: access, personalDirectory: personal, authorize: () => learner, provider: sendV2 });
  const first = study.learn({ topic: goal, remember: true });
  assert.ok(first.grounding);
  const caseFile = { id: 'case', grounding: first.grounding, independent: true, question: '实际领用用途变成自助柜后，要查哪条规定？' };
  const activeExercise = study.learn({ topic: goal, mode: 'practice', exercise: caseFile, resume: true });
  assert.ok(activeExercise.exercise);
  learner = { ...learner, at: '2027-01-02' };
  const expired = study.learn({ topic: goal, mode: 'practice', exercise: caseFile, resume: true });
  assert.equal(expired.exercise,undefined);
  const proof = trace.approvals.find(row=>row.source==='kiosk');
  assert.deepEqual(expired.refreshed,[proof.rule]);
  learner = { ...learner, at: day };
  const recovered = study.learn({ topic: goal, mode: 'practice', exercise: caseFile, resume: true });
  assert.equal(recovered.continued,true);
  assert.ok(recovered.exercise);
  setCurrent(manifests[0],proof.evidence);
  const limited = receiver.receive(taskId,'actual-delivery.json');
  assert.equal(limited.check.usable,false);
  const restrictedLesson = study.learn({ topic: goal, mode: 'practice', exercise: caseFile, resume: true });
  assert.equal(restrictedLesson.exercise,undefined);
  assert.ok(!JSON.stringify(restrictedLesson).includes(caseFile.question));
  setCurrent(manifests[1]);
  signals.length = 0;
  const changed = receiver.receive(taskId,'actual-delivery.json');
  assert.equal(changed.snapshot,manifests[1]);
  assert.equal(changed.check.usable,false);
  assert.ok(changed.check.reopen.some(row=>row.where.includes(proof.rule)));
  const readVersions = [...new Set(signals.filter(row=>row.op==='rulesFor').map(row=>row.snapshot))];
  for (const version of manifests) assert.ok(readVersions.includes(version));
  const liveWork = receiver.prepare(taskId);
  assert.equal(liveWork.snapshot,manifests[1]);
  assert.equal(liveWork.registration.scope.find(row=>row.use===kiosk).decision, 'selection/' + kiosk);
  return { task: trace.task, observations: trace.observations, productionReview: trace.productionReview,
    adoption: trace.adoption, approval: trace.approved,
    publication: trace.publication, ruleIds: trace.approvals.map(row=>row.rule),
    input: { where: authored.input.check.observed.where, lost: blocked.input.check.lost },
    delivery: delivery.location, receipt: { usable: received.check.usable, lost: lostReceipt.check.lost,
      old: manifests[0], current: changed.snapshot, readVersions, reopened: changed.check.reopen, restricted: limited.status },
    learning: { unchangedFactsReused: recovered.continued, atExpiry: expired.refreshed, noReplayAfterWithdrawal: !restrictedLesson.exercise },
    returnedTask: liveWork.registration.scope.find(row=>row.use===kiosk).decision };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [stage, installed, output] = process.argv.slice(2);
  if (stage === 'write') {
    mkdirSync(output);
    await buildChain(resolve(installed),resolve(output));
  } else if (stage === 'read') {
    console.log(JSON.stringify(await readChain(resolve(installed),resolve(output))));
  } else {
    process.stderr.write('Choose write or read\n');
    process.exitCode = 2;
  }
}
