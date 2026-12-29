import type { Row } from './inventory.mjs';
import type { Answer } from './rules.mjs';
import type { BranchRef } from './grid.mjs';
import { canonical } from '../../shared/values.mjs';

type Sequence = { first: string; second: string; firstThenSecond: string; secondThenFirst: string };
type Late = { first: string; late: string; final: string; newResult: string };
type Timing = {
  branch: string; rule?: string; key?: string; why: string; orders?: Sequence[]; late?: Late[];
  evidence: string[]; assumptions?: string[];
};

const name = (row: Row) => row.version ? row.name + '.' + row.version : row.name;
const final = (answer: Answer) => !answer.effect.state || answer.effect.state === 'unchanged' ? answer.state : answer.effect.state;
const identity = (row: Answer) => canonical([row.rule, row.branch, row.use, row.stage]);

export function timing(inventory: Row[], branches: BranchRef[], answers: Answer[]) {
  const order: Timing[] = [];
  const questions: { ask: string; about: string; why: string; branch: string }[] = [];
  const messages = inventory.filter(row => row.kind === 'message');
  const index = new Map(answers.map(answer => [
    canonical([answer.controls, answer.state, answer.event, answer.when, answer.range, answer.use, answer.stage]), answer,
  ]));
  function apply(row: Answer, state: string) {
    return index.get(canonical([row.controls, state, row.event, row.when, row.range, row.use, row.stage]));
  }
  const asked = new Set<string>();
  for (const answer of answers) {
    if (!answer.effect.state || answer.effect.state === 'unchanged' || !answer.state || apply(answer, answer.effect.state)) continue;
    const key = canonical([answer.controls, answer.event, answer.use, answer.stage]);
    if (!asked.has(key)) {
      questions.push({ ask: '同样的请求再来一次会怎样', about: answer.event, why: '缺少重试后的结果', branch: answer.branch });
      asked.add(key);
    }
  }
  for (const { rule, branch } of branches) {
    for (const sent of branch.effect.sends ?? []) {
      const waiting = branch.effect.state ?? 'unchanged';
      const request = messages.find(row => name(row) === sent && row.reply);
      const reply = request?.reply;
      const received = messages.find(row => name(row) === reply?.message && row.way === '接收');
      const key = reply?.key ?? (reply?.keys?.length === 1 ? reply.keys[0] : undefined);
      const evidence = [...new Set([...branch.evidence, ...(request?.evidence ?? []), ...(received?.evidence ?? [])])];
      const about = rule.detail.controls + '/' + waiting + '/' + sent;
      if (!asked.has(about)) {
        questions.push({ ask: '一直等不到结果会怎样', about: waiting, why: '未核实此段等待的恢复条件', branch: branch.id });
        asked.add(about);
      }
      const event = reply?.event ?? received?.entry ?? reply?.message;
      const uses = branch.checkedUses ?? rule.detail.checkedUses;
      const incoming = answers.filter(row => row.controls === rule.detail.controls && row.state === waiting &&
        (!uses?.length || !!row.use && uses.includes(row.use)) &&
        (row.event === event || branches.some(ref => ref.rule.subject === row.rule && ref.branch.id === row.branch &&
          ref.branch.depends_on?.includes(reply?.message ?? ''))));
      if (!request || !received || !key || !request.keys?.includes(key) || !received.keys?.includes(key) ||
          !incoming.length || waiting === 'unchanged') {
        order.push({ branch: branch.id, key, evidence, why: '请求、回执、关联键或处理结果不足，无法核实次序' });
        continue;
      }
      const candidates = incoming.filter(row => final(row) !== waiting);
      const repeat = branch.state?.includes(waiting);
      const reenter = candidates.some(row => branch.state?.includes(final(row)!));
      if (!repeat && !reenter) continue;
      const orders: Sequence[] = [];
      const late: Late[] = [];
      const seen = new Set<string>();
      let partial = false;
      const unique = [...new Map(candidates.map(row => [identity(row), row])).values()];
      if (unique.length > 64) {
        order.push({ branch: branch.id, key, evidence, why: '回执组合过多，需按条件分组复查' });
        continue;
      }
      for (const a of unique) {
        for (const b of unique) {
          if (a.use !== b.use || identity(a) === identity(b) || final(a) === final(b)) continue;
          const afterA = apply(b, final(a)!);
          const afterB = apply(a, final(b)!);
          if (!afterA || !afterB) {
            partial = true;
            continue;
          }
          for (const row of [a, b, afterA, afterB]) evidence.push(...row.evidence);
          const pair = [identity(a), identity(b)].sort().join('/');
          if (repeat && !seen.has(pair)) {
            seen.add(pair);
            orders.push({ first: a.branch, second: b.branch, firstThenSecond: final(afterA)!, secondThenFirst: final(afterB)! });
          }
          if (branch.state?.includes(final(a)!)) {
            const current = apply(a, final(b)!);
            if (current) late.push({ first: a.branch, late: b.branch, final: final(b)!, newResult: final(current)! });
          }
        }
      }
      order.push({
        branch: branch.id, rule: rule.subject, key, evidence: [...new Set(evidence)], orders, late,
        assumptions: ['相同关联值再次使用', '两份结果均符合版本和前提', '两次到达之间无其他动作，另列重提情形'],
        why: partial || !orders.length && !late.length ? '部分先后条件或后续处理缺少依据'
          : '仅见关联键，未核实轮次区分；先后结果按所列条件推演',
      });
    }
  }
  return { order, questions };
}
