"""Fictional operations for the acceptance cases. No network or real records."""
import json
import sys


def apply(operation, data, state, policy_result):
    if operation == 'bind':
        state['bindings'][data['link']] = 'ACTIVE'
        return {'id': data['link']}
    if operation == 'restore':
        state['bindings'][data['link']] = data['archived_state']
        return 'RESTORED'
    if operation == 'enroll':
        key = data['linkId']
        case = data['caseId']
        if state['bindings'].get(key) != 'ACTIVE':
            return 'BINDING_REQUIRED'
        if policy_result == 'REUSABLE':
            state['cases'][case] = 'OPEN'
            return 'OPEN'
        state['cases'][case] = 'PENDING'
        state['events'].append(dict(type='grant.requested.v1', caseId=case, linkId=key))
        return 'PENDING'
    if operation == 'grant.decided.v1':
        case = data['caseId']
        if state['cases'].get(case) != 'PENDING':
            return 'IGNORED'
        if data['decision'] == 'approve':
            state['cases'][case] = 'OPEN'
        elif data['decision'] == 'reject':
            state['cases'][case] = 'REJECTED'
        return 'HANDLED'
    return 'UNMATCHED'


if __name__ == '__main__':
    packet = json.load(sys.stdin)
    outcome = apply(packet['operation'], packet['data'], packet['state'], packet['policy'])
    json.dump({'result': outcome, 'state': packet['state']}, sys.stdout)
