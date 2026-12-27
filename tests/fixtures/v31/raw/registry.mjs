export function register(state, extra = []) {
  const requests = [
    [['cards', 'bind'], ({ link }) => {
      state.bindings[link] = 'ACTIVE';
      return { id: link };
    }],
    [['pay', 'enroll'], ({ linkId, caseId }) => {
      if (state.bindings[linkId] !== 'ACTIVE') return 'BINDING_REQUIRED';
      if (state.reusable.includes(linkId)) {
        state.cases[caseId] = 'OPEN';
        return 'OPEN';
      }
      state.cases[caseId] = 'PENDING';
      state.outbox.push({ type: 'grant.requested.v1', linkId, caseId });
      return 'PENDING';
    }],
    [['cards', 'restore'], ({ link, previous }) => {
      state.bindings[link] = previous;
      return 'RESTORED';
    }],
  ];
  if (extra.includes('partnerEnrollment')) {
    requests.push([['partner', 'enroll'], ({ linkId, caseId }) => {
      state.forwarded.push({ linkId, caseId });
      return 'PENDING';
    }]);
  }

  const messages = new Map([['grant.decided.v1', ({ caseId, decision }) => {
    if (state.cases[caseId] !== 'PENDING') return 'IGNORED';
    if (decision === 'approve') state.cases[caseId] = 'OPEN';
    if (decision === 'reject') state.cases[caseId] = 'REJECTED';
    return 'HANDLED';
  }]]);

  return {
    find(key) {
      return requests.find(([registered]) => key.length === 2
        && key[0] === registered[0] && key[1] === registered[1])?.[1];
    },
    receive(message) {
      return messages.get(message.type)?.(message) ?? 'UNMATCHED';
    },
  };
}
