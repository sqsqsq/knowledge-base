import type { ConventionRule, Operation, Scalar, Value } from '../../ports/conventions.mjs';
import { canonical } from '../../shared/values.mjs';
import { normalized, parseConventionRule } from './format.mjs';
import { compareParsedScopes } from './scope.mjs';

const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);

function output(operation: Operation): Value | undefined {
  if (operation.op === 'copy' && operation.input.from === 'literal') return operation.input.value;
  if (operation.op === 'tuple' && operation.items.every(item => item.from === 'literal' && !Array.isArray(item.value))) {
    return operation.items.map(item => (item as { value: Scalar }).value);
  }
}

function compare(left: ConventionRule, right: ConventionRule) {
  const scope = compareParsedScopes(left.scope, right.scope);
  if (!same(left.identity, right.identity) || scope.relation === 'disjoint') {
    return { disposition: 'parallel', scope } as const;
  }
  if (scope.relation === 'unknown') return { disposition: 'needs_more', scope } as const;
  const before = output(left.operation);
  const after = output(right.operation);
  const constant = before !== undefined && after !== undefined;
  if (!same(left.operation, right.operation) && !(constant && same(before, after))) {
    return { disposition: constant ? 'conflict' : 'needs_more', scope } as const;
  }
  const candidate = { ...left, operation: normalized([left.operation, right.operation])[0]!,
    scope: normalized([...left.scope, ...right.scope]) };
  return { disposition: scope.relation === 'equal' ? 'reuse' : 'combine', scope, candidate } as const;
}

export function compareConventions(left: unknown, right: unknown) {
  return compare(parseConventionRule(left), parseConventionRule(right));
}

export function compareConventionChange({ previous, proposed, current }: {
  previous: unknown; proposed: unknown; current: unknown;
}) {
  const base = previous === null ? null : parseConventionRule(previous);
  const next = parseConventionRule(proposed);
  const installed = current === null ? null : parseConventionRule(current);
  if (same(installed, next)) return { disposition: 'reuse', candidates: [next] } as const;
  if (same(base, installed)) return { disposition: 'take_proposed', candidates: [next] } as const;
  if (same(base, next)) return { disposition: 'keep_current', candidates: installed ? [installed] : [] } as const;
  if (!installed) return { disposition: 'needs_more', candidates: [next], reason: 'current_removed' } as const;

  const difference = compare(installed, next);
  const candidates = normalized([installed, next]);
  if (base && (!same(base.identity, installed.identity) || !same(base.identity, next.identity) ||
      !compareParsedScopes(base.scope, installed.scope).leftCovered ||
      !compareParsedScopes(base.scope, next.scope).leftCovered)) {
    return { disposition: 'needs_more', candidates, difference, reason: 'previous_scope_changed' } as const;
  }
  if (difference.disposition === 'reuse' || difference.disposition === 'combine') {
    return { disposition: difference.disposition, candidates: [difference.candidate], difference } as const;
  }
  return { disposition: difference.disposition, candidates, difference } as const;
}
