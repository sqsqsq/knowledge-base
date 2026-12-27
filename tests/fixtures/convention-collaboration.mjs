import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const fixture = fileURLToPath(import.meta.url);
export const read = path => JSON.parse(readFileSync(path, 'utf8'));
export const write = (path, value) => writeFileSync(path, JSON.stringify(value));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function fail(result) {
  throw Object.assign(new Error(result), { result });
}

export function storage(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=10000; CREATE TABLE IF NOT EXISTS entries (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  return {
    get(key) {
      const row = db.prepare('SELECT v FROM entries WHERE k = ?').get(key);
      return row && JSON.parse(row.v);
    },
    put(key, value) {
      db.prepare('INSERT OR REPLACE INTO entries (k,v) VALUES (?,?)').run(key, JSON.stringify(value));
    },
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close(),
  };
}

export const state = root => storage(join(root, 'integration', 'review.sqlite'));
export const evaluatorState = root => storage(join(root, 'evaluation', 'private.sqlite'));

function evaluateApi(root, action, value) {
  const run = spawnSync(process.execPath, [fixture, root, 'evaluation', action], {
    encoding: 'utf8', input: JSON.stringify(value), timeout: 15000,
  });
  if (run.error || run.status !== 0) throw new Error(run.error ?? run.stderr);
  const answer = JSON.parse(run.stdout);
  if (answer.error) fail(answer.error);
  return answer.result ?? undefined;
}

function evaluatePort(root, shared, conventionRevision) {
  const privateStore = evaluatorState(root);
  function frozen() {
    const frozen = read(join(root, 'evaluation', 'frozen.json'));
    if (!same(frozen.policy, shared.get('policy'))) fail('stale_input');
    return frozen;
  }
  return {
    collaborationV: 1,
    frozen,
    basis(selected, frame) {
      const material = frozen();
      if (material.unavailableAt === frame.site || selected.assembly !== 'framework-build') return;
      const id = frame.evidence[0].id;
      return { evidence: [], references: Object.fromEntries(selected.rules.map(rule =>
        [conventionRevision(rule), [id]])) };
    },
    receipt(trial) {
      const entry = privateStore.get(trial);
      if (entry && same(entry.report.binding.policy, frozen().policy)) return entry.receipt;
    },
    record(request, report) {
      if (!same(frozen().policy, request.binding.policy)) fail('stale_input');
      return privateStore.transaction(() => {
        const existing = privateStore.get(request.id);
        if (existing) return existing.receipt;
        const receipt = { trial: request.id, reference: 'evaluation:' + request.id, verdict: report.verdict };
        privateStore.put(request.id, { receipt, report });
        return receipt;
      });
    },
    close: () => privateStore.close(),
  };
}

function integrationPort(root, workspace, db, options) {
  const permissions = () => db.get('permissions');
  function check() {
    if (!permissions().workspaces.includes(workspace)) fail('out_of_scope');
  }
  function receiptKey(proposal, trial) {
    return 'merge:' + proposal + ':' + trial;
  }
  function reviewed(trial) {
    check();
    return evaluateApi(root, 'reviewed', trial);
  }
  return {
    collaborationV: 1,
    localProposal(revision) {
      check();
      const local = read(join(root, workspace, 'pinned-proposal.json'));
      if (!local.share || local.proposal.workspace !== workspace || local.proposal.revision !== revision) fail('out_of_scope');
      return {
        workspace,
        revision,
        // The private work note and source locators never enter shared receipts.
        evidence: [{ purpose: 'support', reference: 'approved:' + workspace + ':' + revision }],
        change: local.change ?? { kind: 'rule', before: local.proposal.input.before,
          previous: local.previous, proposed: local.proposal.input.rule },
      };
    },
    accept(entry) {
      const result = db.transaction(() => {
        check();
        const key = 'proposal:' + entry.id;
        const prior = db.get(key);
        if (prior && !same(prior, entry)) fail('stale_input');
        if (!prior) db.put(key, entry);
        return { id: entry.id, topic: entry.topic };
      });
      if (options.lose === 'submit') process.exit(74);
      return result;
    },
    read(proposal) {
      return db.transaction(() => {
        check();
        const accepted = db.get('proposal:' + proposal);
        if (!accepted) fail('out_of_scope');
        return { accepted, current: db.get('head'), policy: db.get('policy') };
      });
    },
    trial(request) {
      check();
      const receipt = evaluateApi(root, 'evaluate', request);
      check();
      if (options.lose === 'trial') process.exit(74);
      return receipt;
    },
    reviewed,
    merged(proposal, trial) {
      check();
      return db.get(receiptKey(proposal, trial));
    },
    async merge(request, evaluation) {
      if (options.barrier) {
        write(join(root, 'integration', 'ready-' + workspace), true);
        const deadline = Date.now() + 8000;
        while (!['a', 'b'].every(id => existsSync(join(root, 'integration', 'ready-' + id)))) {
          if (Date.now() >= deadline) throw new Error('merge barrier timed out');
          await setTimeout(15);
        }
      }
      const result = db.transaction(() => {
        check();
        if (!permissions().merge.includes(workspace)) fail('out_of_scope');
        const { proposal, policy, base, candidate } = request.binding;
        const key = receiptKey(proposal, request.id);
        const prior = db.get(key);
        if (prior) return prior;
        if (db.get('head').revision !== base || !same(db.get('policy'), policy)) fail('stale_input');
        if (!same(reviewed(request.id), evaluation) || evaluation.verdict !== 'supported') fail('stale_input');
        const revision = 'ref:' + request.id;
        const formal = { revision, composition: request.candidate };
        const merge = { proposal, trial: request.id, reference: key, revision, combination: candidate };
        db.put(key, merge);
        db.put('formal:' + revision, { formal, merge, binding: request.binding, evaluation });
        db.put('head', formal);
        return merge;
      });
      if (options.lose === 'merge') process.exit(74);
      return result;
    },
    qualification(revision) {
      check();
      const record = db.get('formal:' + revision);
      if (!record) return;
      return { ...record, policy: db.get('policy') };
    },
  };
}

async function main([root, workspace, action]) {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const kit = join(root, workspace, 'kit');
  const { assembleConventionCollaboration, evaluateConventionTrial } = await import(pathToFileURL(
    join(kit, 'api', 'convention-collaboration.mjs')));
  const db = state(root);
  try {
    if (workspace === 'evaluation') {
      const { conventionRevision } = await import(pathToFileURL(join(kit, 'api', 'conventions.mjs')));
      const port = evaluatePort(root, db, conventionRevision);
      try {
        return action === 'evaluate' ? await evaluateConventionTrial(port, input) : port.receipt(input);
      } finally {
        port.close();
      }
    }
    const { args, options } = input;
    const run = assembleConventionCollaboration(integrationPort(root, workspace, db, options));
    return await run[action](...args);
  } finally {
    db.close();
  }
}

if (process.argv[1] === fixture) {
  try {
    console.log(JSON.stringify({ result: (await main(process.argv.slice(2))) ?? null }));
  } catch (error) {
    if (!error.result) throw error;
    console.log(JSON.stringify({ error: error.result }));
  }
}
