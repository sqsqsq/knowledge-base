import { assembleConventionCollaboration, evaluateConventionTrial } from './convention-collaboration.mjs';
import { conventionRevision, conventionsV } from './conventions.mjs';
import { composition, conventionCombination, reference, same, trialId } from '../knowledge/convention-collaboration/compose.mjs';
import { collaborationV } from '../ports/convention-collaboration.mjs';
import type { ConventionCollaborationPort, ConventionGuidance, ConventionTrialPort,
  TrialBinding } from '../ports/convention-collaboration.mjs';
import { installationV } from '../ports/convention-installation.mjs';
import type { ConventionArtifact, ConventionInstallationPort, ConventionMaterial, ConventionRelease, ConventionUse,
  InstallationApproval, InstallationCommit, InstallationReceipt, InstallationScope, InstallationSnapshot } from
  '../ports/convention-installation.mjs';
import { canonical, Problem } from '../shared/values.mjs';

export { installationV } from '../ports/convention-installation.mjs';
export type * from '../ports/convention-installation.mjs';

const scopeOf = ({ target, scope }: InstallationScope) => ({ target, scope });
const compatible = (snapshot: InstallationSnapshot, selected: ConventionMaterial['artifact']['composition']) =>
  snapshot.runtime.assembly === selected.assembly && snapshot.runtime.processing === selected.processing;

// Use the digest of the normalized guidance in the actual composition.
export const conventionGuidanceRevision = (guidance: ConventionGuidance) =>
  reference(composition({ assembly: '-', processing: '-', rules: [], guidance: [guidance] }).guidance[0]);

export function conventionRelease(scope: InstallationScope, artifact: ConventionArtifact): ConventionRelease {
  const identity = {
    ...scopeOf(scope), artifact: artifact.reference, formal: artifact.formal,
    combination: conventionCombination(artifact.composition),
  };
  return { id: reference([installationV, identity]), ...identity };
}

function inspect(snapshot: InstallationSnapshot, material: ConventionMaterial | undefined) {
  if (!material?.artifact.reference || !material.artifact.formal) return;
  const { artifact } = material;
  const supplied = artifact.composition;
  if (!Array.isArray(supplied?.rules) || !Array.isArray(supplied?.guidance) ||
      supplied.guidance.some(item => !item || typeof item !== 'object')) return;
  try {
    const selected = composition(supplied);
    if (!compatible(snapshot, selected)) return;
    const release = conventionRelease(snapshot.policy, { ...artifact, composition: selected });
    const entries = selected.rules.map(rule => {
      const revision = conventionRevision(rule);
      const evidence = Object.hasOwn(material.rules, revision) ? material.rules[revision]! : [];
      return { rule, reference: revision, evidence };
    });
    // An incomplete output group cannot stand in for all its contributors.
    const restricted = new Set(entries.filter(entry => !entry.evidence.length).map(entry => canonical(entry.rule.identity)));
    const rules = entries.filter(entry => !restricted.has(canonical(entry.rule.identity)));
    const guidance = selected.guidance.filter(item => material.guidance.includes(reference(item)));
    const limited = rules.length !== entries.length || guidance.length !== selected.guidance.length;
    return { release, rules, guidance, limited, selected, grants: entries };
  } catch (error) {
    if (error instanceof Problem) return;
    throw error;
  }
}

function loaded(snapshot: InstallationSnapshot, pin: string) {
  const material = snapshot.selected;
  if (material?.release !== pin || !snapshot.head.active) return;
  const checked = inspect(snapshot, material);
  return checked?.release.id === pin ? checked : undefined;
}

function checkReceipt(id: string, receipt: InstallationReceipt) {
  const { effect, after } = receipt;
  if (receipt.id !== id || !after.revision || !receipt.target || !receipt.scope ||
      (effect.kind === 'disable' && after.active !== null) ||
      ((effect.kind === 'activate' || effect.kind === 'recover') &&
        (after.active !== effect.release.id || !same(scopeOf(receipt), scopeOf(effect.release))))) {
    throw new Problem('unavailable', '安装回执与实际操作不一致');
  }
  return receipt;
}

function operationId(id: string) {
  if (typeof id !== 'string' || !id.trim()) throw new Problem('invalid_arguments', '缺少安装操作标识');
}

function readBackStatus(snapshot: InstallationSnapshot | undefined, receipt: InstallationReceipt) {
  if (!snapshot) return 'unconfirmed';
  if (!same(scopeOf(snapshot.policy), scopeOf(receipt))) throw new Problem('out_of_scope', '安装回执超出当前范围');
  if (snapshot.head.revision !== receipt.after.revision) return 'historical';
  if (!same(snapshot.head, receipt.after)) return 'unconfirmed';
  const { effect } = receipt;
  if (effect.kind === 'disable') return snapshot.selected ? 'unconfirmed' : 'confirmed';
  const active = snapshot.head.active && loaded(snapshot, snapshot.head.active);
  if (effect.kind === 'limit') {
    if (!snapshot.head.active) return snapshot.selected ? 'unconfirmed' : 'confirmed';
    if (!active || active.grants.some(entry => entry.evidence.length && effect.rules.includes(entry.reference)) ||
        active.guidance.some(item => effect.guidance.includes(reference(item)))) return 'unconfirmed';
    return 'confirmed';
  }
  return active && !active.limited && same(active.release, effect.release) ? 'confirmed' : 'unconfirmed';
}

export function assembleConventionInstallation(port: ConventionInstallationPort, collaboration: ConventionCollaborationPort,
    evaluator: ConventionTrialPort) {
  if (port?.installationV !== installationV || evaluator?.collaborationV !== collaborationV) {
    throw new Problem('invalid_arguments', '受管安装或评价接口版本不兼容');
  }
  const { qualify } = assembleConventionCollaboration(collaboration);

  async function selectUse(pin?: string): Promise<ConventionUse> {
    const snapshot = await port.read(pin);
    if (!snapshot) return { status: 'raw', reason: 'offline' };
    const release = pin ?? snapshot.head.active;
    if (!release) return { status: 'raw', reason: 'inactive' };
    const checked = loaded(snapshot, release);
    if (!checked) return { status: 'raw', reason: 'recheck' };
    return {
      status: checked.limited ? 'limited' : 'usable', pin: release, guidance: checked.guidance,
      binding: { conventionV: conventionsV, installation: release, processing: snapshot.runtime.processing, rules: checked.rules },
    };
  }

  async function authorized(id: string) {
    const approval = await port.approval(id);
    if (!approval || approval.id !== id) throw new Problem('out_of_scope', '当前宿主未获准执行此安装操作');
    const snapshot = await port.read();
    if (!snapshot) throw new Problem('unavailable', '离线时无法核对安装');
    if (!same(scopeOf(approval), scopeOf(snapshot.policy))) throw new Problem('out_of_scope', '安装操作超出当前范围');
    if (approval.authorization !== snapshot.policy.authorization || !same(approval.expected, snapshot.head)) {
      throw new Problem('stale_input', '安装前版或授权已变化');
    }
    return { approval, snapshot };
  }

  async function candidate(approval: Extract<InstallationApproval, { kind: 'activate' | 'recover' }>,
      snapshot: InstallationSnapshot) {
    let checked;
    if (approval.kind === 'activate') {
      const staged = await port.staged(approval.artifact);
      if (staged?.artifact.reference !== approval.artifact) return;
      checked = inspect(snapshot, staged);
    } else {
      if (!approval.fallback || approval.fallback === snapshot.head.active) return;
      const history = await port.read(approval.fallback);
      if (!history) throw new Problem('unavailable', '无法核对备选安装');
      if (!same(history.head, snapshot.head) || !same(history.policy, snapshot.policy) || !same(history.runtime, snapshot.runtime)) {
        throw new Problem('stale_input', '核对备选安装时前版、权限或运行时已变化');
      }
      checked = loaded(history, approval.fallback);
    }
    if (!checked || checked.limited) return;
    const approved = await qualify(checked.release.formal);
    if (approved.status !== 'eligible') return;
    const { merge, policy, evaluation } = approved.record;
    if (merge.combination !== checked.release.combination || !same(scopeOf(policy), scopeOf(snapshot.policy)) ||
        policy.authorization !== snapshot.policy.authorization) return;

    const active = snapshot.head.active && loaded(snapshot, snapshot.head.active);
    // A failed load leaves raw investigation as the only usable baseline. A
    // recovery can prove the retained fallback against that baseline.
    if (approval.kind === 'activate' && snapshot.head.active && !active) return;
    const baseline = {
      ...snapshot.runtime, rules: active ? active.rules.map(entry => entry.rule) : [], guidance: active ? active.guidance : [],
    };
    const binding: TrialBinding = {
      collaborationV, policy: snapshot.policy,
      proposal: reference([approval.id, checked.release.id, merge.reference, evaluation.reference]),
      base: snapshot.head.revision, baseline: conventionCombination(baseline), candidate: checked.release.combination,
    };
    const trial = {
      id: trialId(binding), binding, current: { revision: binding.base, composition: baseline }, candidate: checked.selected,
    };
    return { release: checked.release, merge, trial };
  }

  async function trial(id: string) {
    operationId(id);
    const { approval, snapshot } = await authorized(id);
    if (approval.kind !== 'activate' && approval.kind !== 'recover') {
      throw new Problem('invalid_arguments', '只有切换或恢复需要旁路试验');
    }
    const prepared = await candidate(approval, snapshot);
    if (!prepared) return { status: 'ineligible' } as const;
    return { status: 'evaluated', receipt: await evaluateConventionTrial(evaluator, prepared.trial) } as const;
  }

  async function readBack(receipt: InstallationReceipt) {
    return { status: readBackStatus(await port.read(), receipt), receipt };
  }

  async function commit(change: InstallationCommit) {
    const { approval, effect } = change;
    const receipt = checkReceipt(approval.id, await port.commit(change));
    if (!same(scopeOf(receipt), scopeOf(approval)) || !same(receipt.effect, effect) ||
        receipt.after.revision === approval.expected.revision ||
        (effect.kind === 'limit' && receipt.after.active !== approval.expected.active)) {
      throw new Problem('unavailable', '持久安装回执与授权操作不一致');
    }
    return readBack(receipt);
  }

  async function apply(id: string) {
    operationId(id);
    const prior = await port.receipt(id);
    if (prior) return readBack(checkReceipt(id, prior));
    const { approval, snapshot } = await authorized(id);
    if (approval.kind === 'limit') {
      const { kind, rules, guidance } = approval;
      if (!rules.length && !guidance.length) throw new Problem('invalid_arguments', '缺少要限用的规则或指引');
      return commit({ approval, effect: { kind, rules, guidance } });
    }
    if (approval.kind === 'disable') return commit({ approval, effect: { kind: 'disable' } });
    const prepared = await candidate(approval, snapshot);
    if (prepared) {
      const frozen = await evaluator.frozen();
      if (!frozen || !same(frozen.policy, prepared.trial.binding.policy)) return { status: 'needs_trial' } as const;
      const evaluation = await evaluator.receipt(prepared.trial.id);
      if (!evaluation) return { status: 'needs_trial' } as const;
      if (evaluation.trial !== prepared.trial.id || !evaluation.reference) {
        throw new Problem('unavailable', '旁路试验回执与实际投放组合不一致');
      }
      if (evaluation.verdict === 'supported') {
        return commit({ approval, effect: { kind: approval.kind, release: prepared.release },
          proof: { merge: prepared.merge, binding: prepared.trial.binding, evaluation } });
      }
      if (approval.kind !== 'recover') return { status: 'ineligible' } as const;
    }
    // A recovery approval permits stopping the affected scope if the fallback fails.
    return approval.kind === 'recover' ? commit({ approval, effect: { kind: 'disable' } }) : { status: 'ineligible' } as const;
  }

  function recheck(pin: string) {
    if (typeof pin !== 'string' || !pin.trim()) throw new Problem('invalid_arguments', '缺少任务固定的 R');
    return selectUse(pin);
  }
  return { select: () => selectUse(), recheck, trial, apply };
}
