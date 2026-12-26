"""Offline integration check, with both generated ZIPs and a caller in a third directory."""
from pathlib import Path
import json
import sys
import tempfile
import subprocess
import zipfile
import hashlib

ROOT=Path(__file__).resolve().parents[1]


def listing(path):
    return {p.relative_to(path).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
            if p.is_file() else None for p in path.rglob('*')}


def verify(tmp):
    packages=tmp/'packages'
    subprocess.run([sys.executable,'-B',str(ROOT/'scripts/package-examples.py'),'--out',str(packages)],
                   check=True,timeout=20)
    active=tmp/'工作目录 A'
    ro=tmp/'接入工具 B'
    caller=tmp/'已有套件 01'
    caller.mkdir()
    for f,d in [('KB-工作区体验包.zip',active),('KB-只读接入体验包.zip',ro)]:
        with zipfile.ZipFile(packages/f) as z:
            assert z.testzip() is None
            agent_files=[n for n in z.namelist() if Path(n).name.casefold()=='agents.md']
            assert agent_files==(['AGENTS.md'] if d==active else [])
            z.extractall(d)
    entry=(active/'AGENTS.md').read_text(encoding='utf8')
    assert entry==(ROOT/'examples/workspace/agent-entry.md').read_text(encoding='utf8')
    assert entry!=(ROOT/'AGENTS.md').read_text(encoding='utf8')
    assert '.agents/kb/guide.md' in entry and '使用说明.md' in entry
    assert (active/'使用说明.md').read_text(encoding='utf8')==(ROOT/'examples/workspace/README.md').read_text(encoding='utf8')
    assert {p.name for p in active.iterdir() if p.is_dir() and p.name.startswith('.')}=={
        '.codex','.claude','.dsh','.agents','.pi'}
    assert not (active/'.agents/skills/kb/SKILL.md').exists()
    assert (active/'.agents/kb/guide.md').is_file()
    for h in ['.codex','.claude','.pi','.dsh']:
        s=(active/h/'skills/kb/SKILL.md').read_text(encoding='utf8')
        assert 'name: kb\n' in s and '.agents/kb/guide.md' in s
    assert not any(p.name.startswith('.') or p.name in ('kb.mjs','kb.workspace.json','kb.cmd') for p in ro.rglob('*'))
    for module in ('reader.mjs','query.mjs'):
        assert (ro/'kit'/module).read_bytes()==(active/'kit'/module).read_bytes()
    for module in (ROOT/'rules').glob('*.mjs'):
        assert (ro/'kit/rules'/module.name).read_bytes()==(active/'kit/rules'/module.name).read_bytes()==module.read_bytes()
    assert (ro/'kit/rules/catalog.json').read_bytes()==(active/'kit/rules/catalog.json').read_bytes()
    cards=json.loads((ro/'kit/rules/catalog.json').read_text(encoding='utf8'))
    assert len(cards)==90 and all('contrast' not in row for row in cards.values())
    assert not (ro/'kit/examples').exists()
    assert not (active/'kit/examples/judgment/cases.mjs').exists()
    ordinary=['node',str(ro/'kit/kb-access.mjs')]
    office=['node','--no-warnings',str(active/'kit/kb.mjs'),'ask','--request-file','-','--json']
    first=listing(tmp)
    def perform(args,req=None,code=0):
        r=subprocess.run(list(map(str,args)),cwd=caller,input=json.dumps(req,ensure_ascii=False).encode('utf8'),
                         capture_output=True,timeout=10)
        assert r.returncode==code,(args,r.stderr.decode('utf8','replace'))
        return json.loads(r.stdout) if r.stdout else None
    assert perform(office[:3]+['status'])['status']=='尚未创建'
    assert 'E1' in perform(office[:3]+['ask'])['evidence']
    assert not (active/'.kb').exists()
    req=json.loads((ro/'context.json').read_text(encoding='utf8'))
    resp=perform(ordinary,req)
    assert resp==perform(office,req)
    assert resp['status']=='partial' and resp['gaps']
    assert resp['items'][1]['via']==['capability.bind','scenario.open','rule.open']
    assert '授权' in resp['items'][1]['content'] and '授权' not in req['question']
    probe=json.loads((ro/'evidence.json').read_text(encoding='utf8'))
    assert probe['ref'] in [r['ref'] for r in resp['items'][1]['evidence']]
    assert probe['snapshot']==resp['snapshot']
    later=perform(ordinary,probe)
    assert later['status']=='ok' and later['items'][0]['content']==resp['items'][1]['content']
    if sys.platform=='win32':
        assert resp==perform([ro/'kb-access.cmd'],req)==perform([active/'kb.cmd',*office[3:]],req)
    for mod,code,status in [({'target':'other'},3,'denied'),({'v':2},2,'invalid_request'),
                            ({'snapshot':'wrong'},4,'version_mismatch'),({'op':'publish'},2,'invalid_request'),
                            ({'question':'未登记的业务'},0,'no_match')]:
        r=perform(ordinary,{**req,**mod},code)
        assert r['status']==status and r['items']==[]
    assert perform(ordinary,{**probe,'ref':'../outside'})['status']=='no_match'
    assert perform(ordinary+['build'],code=2) is None
    modes={k:perform(['node',ro/'kit/suite.mjs',k]) for k in ['legacy','shadow','kb']}
    assert modes['legacy']['primary']==modes['shadow']['primary']
    assert modes['kb']['primary']==modes['shadow']['comparison']
    assert len(modes['legacy']['primary']['items'])==1 and len(modes['kb']['primary']['items'])==2
    assert perform(['node',ro/'kit/suite.mjs','legacy'])==modes['legacy']
    follow=['node',ro/'kit/suite.mjs','handoff']
    flow=perform(follow)
    steps=flow['trace']
    assert steps[0]['objects']==[x['object'] for x in resp['items']]
    assert flow['filterExample']=={'directOnly':['capability.bind'],'lost':['rule.open']}
    assert all(s['decision']['object']=='rule.open' and s['decision']['state']=='待确认'
               and s['decision']['via']==resp['items'][1]['via'] for s in steps)
    assert [s['stage'] for s in steps]==['产品设计','架构设计','方案设计']
    assert steps[1]['ref'].endswith('/E3') and steps[2]['ref'].endswith('/E5')
    assert all(s['snapshot']==resp['snapshot'] and s['status']=='ok' for s in steps[1:])
    assert steps[0]['unresolved']==steps[1]['unresolved']==steps[2]['unresolved']==resp['gaps']
    assert listing(tmp)==first
    (ro/'shared/opening.md').rename(ro/'shared/hidden.md')
    r=perform(ordinary,req)
    assert r['status']=='partial' and len(r['items'])==1 and r['gaps']
    assert len(perform(follow,code=5)['trace'])==1
    assert perform(ordinary,probe,5)['status']=='unavailable'
    assert perform(['node',ro/'kit/suite.mjs','kb','支付授权'],code=5)['primary']['status']=='unavailable'
    comparison=perform(['node',ro/'kit/suite.mjs','shadow','支付授权'])
    assert comparison['primary']==modes['legacy']['primary'] and comparison['comparison']['status']=='unavailable'
    print('PASS: workspace AGENTS.md, human guide, four host entries, shared reader, third-party cwd, legacy/shadow/kb/rollback, evidence, isolation, failures and no writes.')


if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='kb-access-') as s:
        verify(Path(s))
