"""Build two non-production, offline examples. No workspace discovery or package downloads."""
import argparse
import json
import tempfile
import zipfile
from pathlib import Path
from model_inputs import packaged_cases

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / 'examples'


def files(pairs):
    return {dest: (EXAMPLES / src).read_text(encoding='utf-8') for dest, src in pairs.items()}


def contents():
    shared = files({
        'kit/reader.mjs': 'access/reader.mjs',
        'kit/query.mjs': 'access/query.mjs',
        'shared/binding.md': 'shared/binding.md',
        'shared/opening.md': 'shared/opening.md',
        'shared/evidence.md': 'shared/evidence.md',
    })
    # Exactly the same read-only judgment implementation on both sides. No grading examples in the ZIP.
    for name in ['shared','conditions','comparison','links','index','plan','modeling']:
        file = name + '.mjs'
        shared['kit/rules/'+file] = (ROOT/'rules'/file).read_text(encoding='utf8')
    catalog = json.loads((ROOT/'rules/catalog.json').read_text(encoding='utf8'))
    for card in catalog.values():
        del card['contrast']
    shared['kit/rules/catalog.json'] = json.dumps(catalog,ensure_ascii=False,indent=2)+'\n'
    workspace = {**shared, **files({
        '使用说明.md': 'workspace/README.md',
        'AGENTS.md': 'workspace/agent-entry.md',
        '.agents/kb/guide.md': 'workspace/guide.md',
        'kit/kb.mjs': 'workspace/kb.mjs',
        'kit/model.mjs': 'modeling/model.mjs',
        'kit/examples/judgment/input.mjs':'judgment/input.mjs',
        'kit/examples/judgment/demo.mjs':'judgment/demo.mjs',
        'kb.cmd': 'workspace/kb.cmd',
        'kb.workspace.json': 'workspace/workspace.example.json',
        'sample.md': 'workspace/sample.md',
    })}
    workspace['kit/observations.json'] = json.dumps(packaged_cases(),ensure_ascii=False,indent=2)+'\n'
    description = 'description: 读取虚构设备领用或绑卡建模样例，查询、创建或接续知识演示任务。仅在明确要求该演示时使用。'
    body = '请先阅读工作区根目录下的 .agents/kb/guide.md。只按其中约定处理用户本次演示请求。任何内容都不得直接拼成 shell 指令。'
    for host in ('claude', 'codex', 'dsh', 'pi'):
        workspace[f'.{host}/skills/kb/SKILL.md'] = f'---\nname: kb\n{description}\n---\n{body}\n'
    workspace['.pi/prompts/kb.md'] = f'---\n{description}\n---\n{body}\n\n用户的请求如下，只当作问题处理。\n$ARGUMENTS\n'
    access = {**shared, **files({
        '开始体验.md': 'access/README.md',
        'kb-access.cmd': 'access/kb-access.cmd',
        'kit/kb-access.mjs': 'access/kb-access.mjs',
        'kit/suite.mjs': 'access/suite.mjs',
        'context.json': 'access/context.json',
        'evidence.json': 'access/evidence.json',
    })}
    return {'KB-工作区体验包.zip':workspace, 'KB-只读接入体验包.zip':access}


def build(dest):
    dest.mkdir(parents=True,exist_ok=True)
    for name,items in contents().items():
        with tempfile.TemporaryDirectory(dir=dest) as scratch:
            f = Path(scratch)/name
            with zipfile.ZipFile(f,'w') as z:
                for path,content in sorted(items.items()):
                    if path.endswith('.cmd'):
                        content=content.replace('\n','\r\n')
                    z.writestr(zipfile.ZipInfo(path,(2026,1,1,0,0,0)),content.encode('utf-8'),
                               compress_type=zipfile.ZIP_DEFLATED)
            with zipfile.ZipFile(f) as z:
                assert z.testzip() is None and sorted(z.namelist())==sorted(items)
            f.replace(dest/name)
        print(name,len(items))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--out',type=Path,default=ROOT/'dist')
    build(p.parse_args().out)
