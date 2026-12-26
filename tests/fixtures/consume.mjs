// The host keeps the task and sends the real bytes at each boundary.
export function suite(invoke, goal) {
  let state = { ...goal, op: 'prepare' };
  let prepared;
  function prepare() {
    prepared = invoke(state);
    if (prepared.progress) state = { ...state, progress: prepared.progress, snapshot: prepared.snapshot };
    return prepared;
  }
  return {
    prepare,
    choose(scope) {
      state = { ...state, scope };
      return prepare();
    },
    register(items = []) {
      const { snapshot, findings } = prepared;
      return {
        knowledge: { target: state.target, snapshot },
        scope: findings.filter(row => row.use).map(({ use, state, reason, owner, uses, decision }) =>
          ({ use, state, reason, owner, uses, decision })),
        changes: state.changes, rules: findings.filter(row => row.required).map(row => row.rule), items,
      };
    },
    verify(stage, registration, content, revision) {
      return invoke({ ...state, op: 'verify', stage, registration,
        actual: { revision, purpose: '起草', content } });
    },
    receive(registration, content, revision) {
      return invoke({ ...state, op: 'receive', registration,
        actual: { revision, purpose: '接手', content } });
    },
  };
}

export function render(registration, statements, downstream = []) {
  // The caller supplies the statements independently of the extracted rules.
  const { knowledge, scope, rules, changes, items } = registration;
  return JSON.stringify({ knowledge, 用途: scope, 带入的规则: rules, 这次改了什么: changes, items, statements, downstream });
}
