"""Regression checks on released examples only. The answer key stays outside the model input."""
import argparse
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

from model_inputs import collect, packaged_cases

ROOT = Path(__file__).resolve().parents[1]


def exercise(root, archive):
    location, other = root / '安装 A', root / '套件 B'
    other.mkdir()
    with zipfile.ZipFile(archive) as z:
        z.extractall(location)
    entry = location / 'kit/kb.mjs'
    assert json.loads((entry.parent / 'observations.json').read_text(encoding='utf8')) == packaged_cases()

    def call(action,scope='base',data=None,code=0):
        args = [action] if action in ('probe','compare') else [action,scope]
        raw = data if isinstance(data,str) else json.dumps(data,ensure_ascii=False)
        p = subprocess.run(['node','--no-warnings',str(entry),'model',*args], cwd=other,
                           input=raw.encode(),capture_output=True,timeout=10)
        assert p.returncode == code, p.stderr.decode('utf8','replace')
        return json.loads(p.stdout) if p.stdout else None

    draft = call('draft')
    rows = {r['slot']: r for r in draft['slots']}
    # Expectations are written independently of the classification program.
    expected = {
        'object':['resource/binding','resource/agreement','resource/equipment'],
        'property':['field/binding/card','field/binding/channel','field/binding/state','field/agreement/owner',
                    'field/agreement/state','field/equipment/location'],
        'reads':['operation/F5','operation/F6','operation/F8','operation/F11','operation/F14'],
        'rule':['operation/F10','operation/F16'],
        'fact':['resource/external_item','operation/F17']
    }
    assert {s:r['form'] for s,r in rows.items()} == {s:kind for kind,slots in expected.items() for s in slots}
    assert rows['operation/F5']['exits']==[]
    assert rows['operation/F10']['evidence']==['F6','F7','F8','F9','F10']
    assert [x['returns'] for x in rows['operation/F10']['exits']]==['BINDING_REQUIRED','OPEN']
    assert draft['status']=='structural_draft' and len(draft['followUp'])==1
    assert draft['decision']['route']=='retain_evidence'
    assert rows['resource/external_item']['carrier'] is None
    assert 'resource/channel' not in rows

    later=call('draft','more')
    expanded={r['slot']:r for r in later['slots']}
    assert len(expanded)==len(rows)+5
    assert expanded['resource/channel']['form']=='object'
    assert expanded['field/binding/channel']['form']=='property'
    assert expanded['operation/F21']['form']=='reference'
    assert expanded['operation/F21']['evidence']==['F1','F20','F21']
    assert expanded['operation/F10']==rows['operation/F10']
    assert later['snapshot']!=draft['snapshot']
    task=call('task')
    assert task['slots']==list(rows) and 'draft' not in task
    assert all('form' not in r for r in task['facts'])
    # Deliberately hostile, incomplete and overconfident suggestions cannot alter the structural draft.
    baseline={'snapshot':draft['snapshot'],'choices':[]}
    empty=call('check',data=baseline)
    assert empty['matched']==0 and empty['draft']==draft
    test=copy.deepcopy(baseline)
    test['choices']=[
        dict(slot='resource/agreement',form='NewType',evidence=['F3','F4']),
        dict(slot='operation/F5',form='rule',evidence=['F5']),
        dict(slot='field/binding/channel',form='object',evidence=['F1']),
        dict(slot='operation/F10',form='rule',evidence=['F10']),
        dict(slot='resource/external_item',form='object',evidence=['F11']),
        dict(slot='operation/F16',form='rule',evidence=['F14','F15','F999']),
        dict(slot='operation/F6',form='reads',evidence=['F6'],approved=True),
        dict(slot='operation/F17',form='fact',evidence=['F17']),
        dict(slot='operation/F17',form='rule',evidence=['F17']),
        dict(slot='invented',form='class',evidence=[])]
    bad=call('check',data=test)
    assert bad['extra']==1 and bad['matched']==0 and bad['draft']==draft
    assert {x['problem'] for x in bad['issues']}=={'missing','wrong_form','wrong_evidence','duplicate','unexpected_fields'}
    call('check','more',test,2)
    call('check',data=dict(snapshot=draft['snapshot'],choices={}),code=2)
    call('draft','unknown',code=2)
    valid={'snapshot':draft['snapshot'],'choices':[dict(slot=r['slot'],form=r['form'],evidence=r['evidence'][::-1])
                                               for r in rows.values()]}
    assert call('check',data=valid)['matched']==len(rows)
    # A later test that uses a read is not a precondition of that read.
    inverted=copy.deepcopy(valid)
    for proposal in inverted['choices']:
        later_exit={'operation/F6':'F7','operation/F8':'F9','operation/F14':'F15'}.get(proposal['slot'])
        if later_exit:
            proposal['evidence'].append(later_exit)
    repaired=call('check',data=inverted)
    assert len(repaired['issues'])==3 and all(x['problem']=='wrong_evidence' for x in repaired['issues'])
    assert repaired['draft']==draft
    wrapped='```json\r\n'+json.dumps(valid)+'\r\n```'
    assert call('check',data=wrapped)['matched']==len(rows)
    call('check',data=wrapped+'\n'+wrapped,code=2)
    probe=call('probe')
    a,b=probe['versions']
    assert a['reads']==b['reads']
    assert a['scoped']==a['expected']==a['observed']=='OPEN' and '不发送' in a['outcome']
    assert b['scoped']==b['expected']==b['observed']=='send' and '继续发送' in b['outcome']
    assert probe['route']=='reuse_scoped_rule' and probe['readsOnlyControl']=='representation_gap'
    comparison=call('compare')
    assert comparison['decision']['route']=='reuse_existing' and comparison['decision']['covered']==5
    assert comparison['decision']['pending']==[] and '无需扩展本体' in comparison['decision']['summary']
    assert expanded['resource/channel']['carrier']=='BusinessObject'
    assert expanded['field/binding/channel']['carrier']=='Property'
    assert expanded['operation/F21']['carrier']=='references'
    assert comparison['after']['retained']==['field/binding/channel']
    assert comparison['before']['properties'][0]['proof'][0]['excerpt'].startswith('store.create')
    assert [x['id'] for x in comparison['after']['additions'][-1]['proof']]==['F1','F20','F21']
    assert all(x['excerpt'] for x in draft['locations'].values())
    def judge(*args,code=0):
        p=subprocess.run(['node','--no-warnings',str(entry),'judge',*args],cwd=other,capture_output=True,timeout=10)
        assert p.returncode==code,p.stderr.decode('utf8','replace')
        return json.loads(p.stdout) if p.stdout else None
    assert 'contrast' not in judge('CQ-D2')
    assert 'applicability' in judge()['goals']
    plan=judge('plan','applicability','changed_scope','transfer')
    assert {x['id'] for x in plan['questions']}>={'T2','T3','T4','CQ-D1','CQ-D2'}
    assert {x['form'] for x in plan['requirements']}>={'rule','link','task','evidence'}
    judge('plan','foo',code=2)
    judge('CQ-UNKNOWN',code=2)
    trial=judge('demo')
    assert trial['transition']==dict(directOnly='handoff_gap',labelOnly='handoff_gap',omittedClause='handoff_gap',
                                     restored='handoff_preserved',forcedClosure='handoff_gap')
    assert len(trial['conditionalRows']['rows'])==3
    assert '授权' in trial['handoff']['received']['topic'] and 'REUSABLE' in trial['evidence']['content']
    assert trial['current']['state']=='pending'
    assert trial['retrieval']['direct']==['capability.bind']
    assert trial['retrieval']['related']==trial['retrieval']['omittedByDirectOnly']==['rule.open']
    assert [s['applicability'] for s in trial['hypotheticalOnly']]==['excluded','applicable']
    model=judge('structure')
    assert model['contrast']==dict(action='reuse_existing',fits=['rule'])
    assert {s['form'] for s in model['placement']}=={'object','field','link','rule','evidence'}
    assert [s['destination'] for s in model['placement'] if s['slot']=='resource/external_item']==['retain_evidence']

    # Fresh observations are supplied by the trusted test driver, not by a model.
    def run_source(source):
        script="import {classify} from './model.mjs';import {readFileSync} from 'node:fs';console.log(JSON.stringify(classify(JSON.parse(readFileSync(0,'utf8')))))"
        data=collect({'case.py':source})
        result=subprocess.check_output(['node','--input-type=module','-e',script],
                                       input=json.dumps(data).encode(),cwd=entry.parent,timeout=10)
        return json.loads(result)

    counter="def make(key):\n    store.create('x', key, label=key)\n\ndef change(key):\n    store.update('x', key, state='closed')\n"
    assert run_source(counter)['slots'][0]['form']=='object'
    assert run_source(counter.replace("update('x', key","update('x', alternate"))['slots'][0]['form']=='fact'
    lookup="def inquiry(key):\n    return store.get('x',key)\n"
    assert run_source(lookup)['followUp'] and not run_source(lookup+counter)['followUp']
    indirect=run_source("def inspect(key):\n    owner=store.get('x',key)\n    return store.get('y',owner.code)\n")
    assert all(s['evidence'] and all(ref in indirect['locations'] for ref in s['evidence']) for s in indirect['slots'])
    assert all(all(ref in indirect['locations'] for ref in gap['refs']) for gap in indirect['followUp'])
    guarded="def foo(key):\n    obj=store.get('x',key)\n    if obj.state=='A':\n        return 'SKIP'\n    send('evt',key)\n"
    assert run_source(guarded)['slots'][-1]['form']=='rule'
    interrupted=run_source(guarded.replace("    send(", "    unknown()\n    send("))
    assert interrupted['followUp'] and all(s['form']!='rule' for s in interrupted['slots'])
    assert not (location/'.kb').exists() and not list(other.iterdir())
    print('PASS: 18 base slots, 23 after new evidence. Empty and incorrect suggestions leave candidates unchanged.')
    print('PASS: contrast, guard evidence, channel references, cross-domain, changed key, unknown syntax, stale input, no writes.')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--archive',type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='kb-structure-') as folder:
        root=Path(folder)
        if not args.archive:
            subprocess.run([sys.executable,'-B',str(ROOT/'scripts/package-examples.py'),'--out',str(root)],check=True)
        exercise(root,args.archive or root/'KB-工作区体验包.zip')
