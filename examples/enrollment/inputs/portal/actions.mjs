// Fictional caller. The test driver supplies local functions for the two contracts.
export async function save(link, request) {
  return request('bind', { link })
}

export async function open(caseId, link, request) {
  const saved = await request('bind', { link })
  return request('enroll', { caseId, linkId: saved.id })
}

export function respond(message, choice, recordGrant, publish) {
  if (message.type !== 'grant.requested.v1') return
  if (choice === 'no_reply') return
  if (choice === 'approve') recordGrant(message.linkId)
  publish({ type: 'grant.decided.v1', caseId: message.caseId, decision: choice })
}
