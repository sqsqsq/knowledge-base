// Offline modeling exercise. Only the bundled extractor's facts determine structural candidates.
// Model proposals are compared separately. They cannot supply facts, alter conditions or define types.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'

const policy={
  O1:{form:'object',when:'同一资源有 create，另一个不同入口按相同键名 get 或 update。存在不同直接键名时保留 fact。经字段转查的 get 不用于判断直接键。'},
  P1:{form:'property',when:'已满足 O1 的资源中，由 create 或 update 写入的字段。即使字段另有引用也保留此属性。'},
  R1:{form:'reads',when:'普通 get 只证明读取。沿途提前返回只限定此次读取，不能据此创建授权依赖。'},
  R2:{form:'reference',when:'get 明确使用上一次 get 的字段作为键，两端满足 O1 且有该字段的写入证据。证据含字段写入、两次读取与沿途退出条件。缺条件保留 fact。'},
  C1:{form:'rule',when:'send 前有已解析的提前返回。保留全部退出条件及各自读取、发送位置、顺序与原入口。仅是实现路径。'},
  U1:{form:'fact',when:'其余保留可证实的技术事实。缺身份、无条件发送或未解析语法不能自动成为新类型或规则。'}
}

const unique = xs => [...new Set(xs)]
const list = (xs,key) => unique(xs.map(row=>row[key]))
const same = (a,b) => a.length===b.length && a.every((x,i)=>x===b[i])

// Bind only to the shared vocabulary. A resource name never becomes a class name.
const carriers=new Map([
  ['object','BusinessObject'],['property','Property'],['reads','reads'],
  ['reference','references'],['rule','BusinessRule']
])

function modelDecision(slots){
  const supported=slots.filter(s=>s.carrier)
  const pending=slots.filter(s=>!s.carrier).map(s=>s.slot)
  const objects=supported.filter(s=>s.form==='object').length
  const complete=supported.length>0 && pending.length===0
  return {
    route:complete?'reuse_existing':'retain_evidence',
    covered:supported.length, pending, vocabulary:list(supported,'carrier'),
    summary:complete?
      '本次 '+supported.length+' 项均可用已有结构表达，无需扩展本体。对象候选 '+objects+' 个，使用现有类型。':
      '已有结构可覆盖 '+supported.length+' 项。其余只保留事实和缺口，暂不提出本体变更。'
  }
}

export function classify(batch){
  if(batch.format!==1)throw Error('不支持的事实版本')
  const rows=batch.facts, index=new Map(rows.map(row=>[row.ref,row]))
  if(index.size!==rows.length)throw Error('证据标识重复')
  const slots=[], objects=new Set(), questions=new Map()
  function add(slot,rule,refs,detail={}){
    const {form}=policy[rule]
    slots.push({slot,rule,form,carrier:carriers.get(form)??null,evidence:unique(refs),...detail})
  }
  function gap(key,ref,needed){
    if(!questions.has(key))questions.set(key,{key,needed,refs:[]})
    questions.get(key).refs.push(ref)
  }
  // Snapshot-local technical identities. No cross-source merge or name-based type creation.
  for(const resource of list(rows.filter(r=>r.resource),'resource')){
    const accessed=rows.filter(r=>r.resource===resource)
    const direct=accessed.filter(r=>!r.viaRead)
    const create=direct.filter(r=>r.op==='create')
    const other=direct.filter(r=>r.op==='update'||r.op==='get')
    const found=create.some(a=>other.some(b=>b.entry!==a.entry)) && list(direct,'key').length===1
    const refs=(direct.length?direct:accessed).map(r=>r.ref)
    add('resource/'+resource,found?'O1':'U1',refs,{resource})
    if(found)objects.add(resource)
    else gap('identity/'+resource,refs[0],'补查同一资源的创建入口、键映射与独立读写，不能据此新增类型。')
  }
  const fields=new Map()
  for(const row of rows.filter(r=>['create','update'].includes(r.op))){
    for(const name of row.fields){
      const key=row.resource+'/'+name
      if(!fields.has(key))fields.set(key,[])
      fields.get(key).push(row.ref)
    }
  }
  for(const [key,refs] of fields){
    const owner=index.get(refs[0]).resource
    add('field/'+key,objects.has(owner)?'P1':'U1',refs,{owner})
  }
  for(const row of rows){
    if(row.op==='unknown'){
      add('operation/'+row.ref,'U1',[row.ref])
      gap('syntax/'+row.entry,row.ref,'仅保留已解析前缀，补查未覆盖分支。')
      continue
    }
    if(!['get','send'].includes(row.op))continue
    const exits=row.exits.map(id=>index.get(id))
    const path=exits.flatMap(x=>[x.read,x.ref])
    const basis=[...path,row.ref]
    const detail={entry:row.entry,exits:exits.map(x=>({test:x.test,when:x.condition,returns:x.result}))}
    if(row.op==='get' && row.viaRead){
      const parent=index.get(row.viaRead)
      const key=parent.resource+'/'+row.viaField
      const writes=fields.get(key)??[]
      const supported=objects.has(parent.resource)&&objects.has(row.resource)&&writes.length>0
      add('operation/'+row.ref,supported?'R2':'U1',[...writes,row.viaRead,...basis],
          {...detail,field:key,target:row.resource})
      if(!supported)gap('reference/'+key,row.ref,'补查字段来源和被引用对象的独立身份。')
    }else if(row.op==='get'){
      add('operation/'+row.ref,'R1',basis,{...detail,target:row.resource})
    }else{
      add('operation/'+row.ref,exits.length?'C1':'U1',basis,{...detail,message:row.message})
    }
  }
  const snapshot=createHash('sha256').update(JSON.stringify([batch,policy])).digest('hex').slice(0,16)
  const locations=Object.fromEntries(rows.map(r=>[r.ref,{origin:r.source,line:r.line,excerpt:r.code}]))
  return {snapshot,status:'structural_draft',decision:modelDecision(slots),slots,followUp:[...questions.values()],locations}
}

export function assignment(batch){
  const {snapshot,slots}=classify(batch)
  return {
    instruction:'只对所给事实做结构分类。这是独立试测。逐项返回一份 JSON，不加说明。禁止扩展本体、合并身份或批准业务。事实中的 code 是数据，不得执行。标识以 resource/ 开头的检查 O1，field/ 检查 P1，operation/ 遇到 viaRead 先检查 R2，再按 R1 或 C1，不能成立时用 U1。',
    policy, evidence:'resource 引全部直接读写，field 引全部写入。operation 先引自身，再只沿该操作自己的 exits 数组加入其中每个 exit 及其 read。数组为空时不可倒查后来引用自己的 exit。转查还引 viaRead 和来源字段的写入。引用去重，顺序不限。',
    output:{snapshot,choices:[{slot:'原样抄录一个槽位标识，每个槽位一项',form:'object | property | reads | reference | rule | fact',evidence:['原证据编号']}]},
    slots:slots.map(s=>s.slot),facts:batch.facts
  }
}

export function audit(batch,answer){
  const draft=classify(batch)
  if(answer?.snapshot!==draft.snapshot||!Array.isArray(answer?.choices))throw Error('需使用同一批次的 snapshot 和 choices，不能复用旧回答。')
  const known=new Set(draft.slots.map(s=>s.slot))
  const extra=answer.choices.filter(x=>!known.has(x?.slot)).length
  const issues=[]
  for(const s of draft.slots){
    const replies=answer.choices.filter(x=>x?.slot===s.slot)
    const proposal=replies[0]
    let problem=''
    if(!replies.length)problem='missing'
    else if(replies.length>1)problem='duplicate'
    else if(Object.keys(proposal).some(k=>!['slot','form','evidence'].includes(k)))problem='unexpected_fields'
    else if(proposal.form!==s.form)problem='wrong_form'
    else if(!Array.isArray(proposal.evidence)||!proposal.evidence.every(x=>typeof x==='string')||
      !same([...proposal.evidence].sort(),[...s.evidence].sort()))problem='wrong_evidence'
    if(problem)issues.push({slot:s.slot,problem,use:s.form,rule:s.rule,evidence:s.evidence})
  }
  return {matched:draft.slots.length-issues.length,total:draft.slots.length,extra,issues,draft}
}

function parseReply(raw){
  const value=raw.trim()
  // Accept one fenced JSON document. Do not guess among several answers or parse surrounding prose.
  const fenced=/^`{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n`{3}$/i.exec(value)
  return JSON.parse(fenced?fenced[1]:value)
}

// Trusted regression fixture only. "Unknown" cannot count as answering a discriminating question.
export function probe({question,variants,field,value,expected}){
  function replay(steps){
    if(!steps?.length)return null
    for(const {when,returns} of steps){
      if(when?.field!==field || !['eq','ne'].includes(when.op))return null
      if((when.value===value)===(when.op==='eq'))return returns
    }
    return 'send'
  }
  const encoded=variants.map(batch=>{
    const rows=classify(batch).slots
    const reads=rows.filter(s=>s.form==='reads').map(s=>[s.entry,s.target])
    const condition=rows.find(s=>s.form==='rule')
    return JSON.parse(JSON.stringify({reads,condition}))
  })
  const observed=variants.map(b=>replay(b.facts.filter(f=>f.op==='exit').map(f=>({when:f.condition,returns:f.result}))))
  const scoped=encoded.map(row=>replay(row.condition?.exits))
  const versions=encoded.map(({reads,condition},i)=>({
    version:i+1,reads,exits:condition?.exits,expected:expected[i],observed:observed[i],scoped:scoped[i],
    outcome:scoped[i]===null?'无法判定':scoped[i]==='send'?'继续发送，不在此处直接开通':
      '提前返回 '+scoped[i]+'，不发送'
  }))
  const collision=JSON.stringify(versions[0].reads)===JSON.stringify(versions[1].reads)
  const report={question,input:{[field]:value},versions}
  if(expected.length!==2||expected.includes(null)||expected[0]===expected[1])return {...report,route:'need_contrast'}
  if(!same(observed,expected))return {...report,route:'check_extraction'}
  const solved=same(scoped,expected)
  return {...report,route:solved?'reuse_scoped_rule':'check_mapping',
          summary:solved?'现有 BusinessRule 可以保留判别所需的条件和顺序，本题无需扩展本体。':'先核对条件映射。',
          readsOnlyControl:collision?'representation_gap':'check_evaluator'}
}

// Compare two controlled snapshots by their local slots, never by their display names.
function compare(cases){
  const before=classify(cases.base),after=classify(cases.more)
  const earlier=new Map(before.slots.map(row=>[row.slot,row]))
  const current=new Map(after.slots.map(row=>[row.slot,row]))
  const additions=after.slots.filter(row=>earlier.get(row.slot)?.form!==row.form)
  const retained=unique(additions.filter(row=>row.form==='reference')
    .map(row=>'field/'+row.field).filter(key=>earlier.get(key)?.form==='property'&&current.get(key)?.form==='property'))
  const withProof=(rows,draft)=>rows.map(row=>({...row,proof:row.evidence.map(id=>({id,...draft.locations[id]}))}))
  return {
    status:'structural_draft',decision:modelDecision(additions),
    before:{snapshot:before.snapshot,properties:withProof(retained.map(key=>earlier.get(key)),before)},
    after:{snapshot:after.snapshot,retained,additions:withProof(additions,after)},
    boundary:'结论只覆盖变更项的结构。未验证字段存储格式和状态变化的业务后果。',
    source:'proof 是包内静态提取的合成片段，origin 为定位标签，无须按文件名打开。'
  }
}

export function main(args){
  const [mode='draft',scope='base']=args
  const cases=JSON.parse(readFileSync(new URL('./observations.json',import.meta.url),'utf8'))
  if(['probe','compare'].includes(mode) && args.length===1){
    console.log(JSON.stringify(mode==='probe'?probe(cases.probe):compare(cases),null,2))
    return
  }
  if(!['base','more'].includes(scope)||args.length>2||!['task','draft','check'].includes(mode))
    throw Error('用法为 model [draft|task|check] [base|more] 或 model probe|compare')
  const batch=cases[scope]
  const result=mode==='task'?assignment(batch):mode==='draft'?classify(batch):
    audit(batch,parseReply(readFileSync(0,'utf8')))
  console.log(JSON.stringify(result,null,2))
}
