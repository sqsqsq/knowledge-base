// Offline verification of independent synthetic inputs. This does not call the future kb CLI.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, writeFileSync, realpathSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

const sample = fileURLToPath(new URL('../examples/enrollment/inputs/', import.meta.url))
const base = realpathSync(tmpdir())
const root = realpathSync(mkdtempSync(join(base, 'kb-scenario-')))
const front = join(root, '页面 front')
const service = join(root, '处理服务')
const notes = join(root, 'notes')
const knowledge = join(root, 'shared')
const py = process.platform === 'win32' ? 'python' : 'python3'
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' }
for (const key of Object.keys(env)) {
  if (['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_CONFIG_COUNT','GIT_CONFIG_PARAMETERS'].includes(key)) delete env[key]
}
const git = (dir, ...args) => execFileSync('git', ['-c','core.hooksPath=' + join(root, 'hooks'), '-c','core.autocrlf=false',
  '-c','user.name=Fixture', '-c','user.email=fixture@example.invalid', ...args],
  { cwd:dir, env, encoding:'utf8', windowsHide:true, timeout:15000 }).trim()
const read = file=>readFileSync(file,'utf8')
const hash = file=>createHash('sha256').update(readFileSync(file)).digest('hex')
function init(path, directory, file) {
  cpSync(join(sample,directory),path,{recursive:true})
  git(path,'init','-q','--template='+join(root,'hooks'),'-b','codex/base')
  git(path,'add','--',file)
  git(path,'commit','-qm','Synthetic source only')
  return git(path,'rev-parse','HEAD')
}
async function simulate(api,mode,policy,choice,options={}) {
  let state={bindings:{},cases:{},events:[],grants:{}}
  const request=(operation,data)=>{
    const out=JSON.parse(execFileSync(py,['-I','-B',join(service,'operations.py')],{
      cwd:root,input:JSON.stringify({operation,data,state,policy}),encoding:'utf8',timeout:15000,windowsHide:true
    }))
    state=out.state
    return out.result
  }
  let response=null
  if(mode==='save')response=await api.save('L',request)
  else if(mode==='direct')response=request('enroll',{caseId:'C',linkId:'L'})
  else if(mode==='restore')response=request('restore',{link:'L',archived_state:'INACTIVE'})
  else response=await api.open('C','L',request)
  const asked=state.events.length
  const returned=[]
  for(const msg of state.events.splice(0)){
    api.respond(msg,choice,k=>{state.grants[k]='ACTIVE'},m=>returned.push(m))
  }
  if(options.unbind)state.bindings.L='INACTIVE'
  for(const msg of returned)request(options.mismatch?'grant.decided.v2':msg.type,msg)
  return [response,state.bindings.L??null,state.cases.C??null,asked,!!state.grants.L]
}
try {
  mkdirSync(join(root,'hooks'))
  const a=init(front,'portal','actions.mjs')
  const b=init(service,'service','operations.py')
  cpSync(join(sample,'notes'),notes,{recursive:true})
  const source=join(service,'operations.py')
  const memo=join(notes,'proposal.md')
  const old=read(source), noteV1=hash(memo)
  const api=await import(pathToFileURL(join(front,'actions.mjs')).href)
  const checks=[
    ['save','NONE','no_reply',{},[{id:'L'},'ACTIVE',null,0,false]],
    ['direct','REUSABLE','approve',{},['BINDING_REQUIRED',null,null,0,false]],
    ['restore','NONE','no_reply',{},['RESTORED','INACTIVE',null,0,false]],
    ['open','REUSABLE','reject',{},['OPEN','ACTIVE','OPEN',0,false]],
    ['open','NEW','approve',{},['PENDING','ACTIVE','OPEN',1,true]],
    ['open','NEW','reject',{},['PENDING','ACTIVE','REJECTED',1,false]],
    ['open','NEW','no_reply',{},['PENDING','ACTIVE','PENDING',1,false]],
    ['open','NEW','approve',{mismatch:true},['PENDING','ACTIVE','PENDING',1,true]],
    ['open','NEW','approve',{unbind:true},['PENDING','INACTIVE','OPEN',1,true]],
    ['open','REGION_MUTUAL','reject',{},['PENDING','ACTIVE','REJECTED',1,false]]
  ]
  for(const [mode,policy,choice,opts,expected] of checks){
    assert.deepEqual(await simulate(api,mode,policy,choice,opts),expected,JSON.stringify({mode,policy,choice,opts}))
  }
  assert.equal(git(front,'status','--porcelain'),'')
  assert.equal(git(service,'status','--porcelain'),'')
  git(service,'switch','-qc','codex/new-condition')
  const changed=old.replace("policy_result == 'REUSABLE'","policy_result in ('REUSABLE', 'REGION_MUTUAL')")
  assert.notEqual(changed,old)
  writeFileSync(source,changed)
  assert.equal(git(service,'rev-parse','HEAD'),b)
  assert.notEqual(git(service,'status','--porcelain'),'')
  git(service,'add','--','operations.py')
  git(service,'commit','-qm','Only the allowed return values changed')
  assert.notEqual(git(service,'rev-parse','HEAD'),b)
  assert.equal(git(service,'show',b+':operations.py'),old.trim())
  assert.notEqual(read(source).trim(),old.trim())
  assert.equal(git(front,'rev-parse','HEAD'),a)
  assert.deepEqual(await simulate(api,'open','REGION_MUTUAL','reject'),['OPEN','ACTIVE','OPEN',0,false])
  for (const [mode,policy,choice,opts,expected] of checks.slice(0,-1)) {
    assert.deepEqual(await simulate(api,mode,policy,choice,opts),expected)
  }
  writeFileSync(memo,read(memo)+'\n本次仍未裁决。\n')
  assert.notEqual(hash(memo),noteV1)
  const k=init(knowledge,'../../shared','.')
  const page=join(knowledge,'opening.md')
  const stable=read(page)
  git(knowledge,'switch','-qc','codex/draft')
  writeFileSync(page,stable+'\n仅评审分支中的提议。\n')
  git(knowledge,'add','--','opening.md')
  git(knowledge,'commit','-qm','Unmerged proposal')
  assert.notEqual(git(knowledge,'rev-parse','HEAD'),k)
  assert.equal(git(knowledge,'rev-parse','refs/heads/codex/base'),k)
  assert.equal(git(knowledge,'show','refs/heads/codex/base:opening.md'),stable.trim())
  assert.notEqual(git(knowledge,'show','HEAD:opening.md'),stable.trim())
  console.log('PASS: 2 temporary Git roots + 1 ordinary directory; 10 baseline cases; dirty file, branch and document changes; 1 changed outcome, 9 controls')
  console.log('PASS: separate temporary knowledge Git; unmerged draft and explicit official ref return different content')
  console.log('Scope: fixture behavior only. No model, enterprise platform or production CLI tested.')
} finally {
  if (dirname(root)!==base || !basename(root).startsWith('kb-scenario-') || realpathSync(root)!==root) throw Error('Unexpected test root')
  rmSync(root,{recursive:true,force:true,maxRetries:3})
}
