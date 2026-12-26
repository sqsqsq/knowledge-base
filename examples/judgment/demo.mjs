// A sample design suite. Reads the same published data as the existing read-only demo.
// Input adapters below are limited to this fixture. Never infer edge types from an arbitrary via array.
import {evaluate} from '../../rules/index.mjs'
import {pendingFor,runPlan} from '../../rules/plan.mjs'
import {packet} from './input.mjs'
import {createHash} from 'node:crypto'

// Only the controlled two-column reading-page layout from examples/shared.
// A production connector must supply the approved clause list for the selected release.
export function clausesOf(page,basis){
  const lines=page.split(/\r?\n/)
  const start=lines.indexOf('| 条件 | 在这个版本中看到的结果 |')
  if(start<0||lines[start+1]!=='|---|---|')return []
  const clauses=[]
  for(const line of lines.slice(start+2)){
    if(!line.startsWith('|'))break
    const parts=line.split('|').map(s=>s.trim())
    if(parts.length!==4||!parts[1]||!parts[2])return []
    const mark=createHash('sha256').update(line).digest('hex').slice(0,12)
    clauses.push({ref:basis+'#'+mark,when:parts[1],effect:parts[2]})
  }
  return clauses
}

export function demo(read){
  const request={v:1,op:'context',requestId:'first',target:'sample-k',question:'新增手工绑卡，本期不做扫描'}
  const response=read(request)
  const {target,snapshot}=response
  const direct=response.items.filter(row=>row.via.length===1).map(row=>row.object)
  const related=response.items.filter(row=>row.via.length>1).map(row=>row.object)
  const retrieval={direct,related,omittedByDirectOnly:related.filter(id=>!direct.includes(id))}
  const report={request,status:response.status,snapshot,gaps:response.gaps,retrieval}
  if(!snapshot||!['ok','partial'].includes(response.status))return report
  const binding=response.items.find(x=>x.object==='capability.bind')
  const opening=response.items.find(x=>x.object==='rule.open')
  const basis=opening?.evidence.find(e=>e.ref.endsWith('/E3'))
  if(!binding||!basis)return {...report,status:'partial',gaps:[...report.gaps,'未核到完整的关联与引用']}
  const verified=read({v:1,op:'evidence',requestId:'readback',target,snapshot,ref:basis.ref})
  const page=verified.items.find(row=>row.object===opening.object&&row.evidence.some(e=>e.ref===basis.ref))
  if(verified.status!=='ok'||verified.snapshot!==snapshot||!page){
    const status=verified.status==='ok'?(verified.snapshot!==snapshot?'version_mismatch':'unavailable'):verified.status
    return {...report,status,gaps:[...report.gaps,'关联条款未能在原版本回读']}
  }
  // The sample's two uses and the applicable scenario are recorded explicitly in the shared source.
  const reference=binding.evidence.find(e=>e.ref.endsWith('/E1'))
  if(!reference||opening.via.length!==3||opening.via[0]!==binding.object||opening.via[1]!=='scenario.open'||
      opening.via[2]!==opening.object)return {...report,status:'partial',gaps:[...report.gaps,'入口引用或关联路径不完整']}
  const frame={scope:target,subject:opening.object,snapshot,events:['transfer']}
  function transfer(rows){
    const records=packet({},rows,opening.object,snapshot,target)
    return runPlan(frame,{T3:records,T4:records})
  }
  const edges=[
    {from:opening.via[1],rel:'uses',to:binding.object},
    {from:opening.object,rel:'constrains',to:opening.via[1]}
  ]
  const search=packet({start:binding.object},edges,binding.object,snapshot,target)
  search.observations.forEach((o,i)=>{o.locator=i===1?basis.ref:reference.ref})
  const paths=evaluate('CQ-D1',search)
  const rule={id:opening.object,when:{scenario:opening.via[1]},effect:'核实授权复用与回执'}
  const scope=(values,mode)=>{
    const p=packet({values},[rule],opening.object,snapshot,target)
    p.observations[0].locator=basis.ref
    return {mode,values,...evaluate('CQ-D2',p)}
  }
  // The source has no mapping from manual or scanned entry to a scenario.
  const scopeCases={
    manual:scope({method:'manual'},'current'),
    save:scope({scenario:'scenario.save'},'hypothesis'),
    open:scope({scenario:'scenario.open'},'hypothesis')
  }
  const matrix=clausesOf(page.content,basis.ref)
  const initial=clausesOf(opening.content,basis.ref)
  if(!matrix.length || initial.some((c,i)=>matrix[i]?.ref!==c.ref))
    return {...report,status:'partial',paths,gaps:[...report.gaps,'条件表缺失或同版两次读到的条款不一致']}
  const required={...frame,question:'CQ-D2',decision:rule.id,owner:'产品范围责任方',clauses:matrix.map(c=>c.ref)}
  const [obligation]=pendingFor(scopeCases.manual,[required])
  if(!obligation)return {...report,status:'partial',paths,scopeCases}
  const dropped=transfer([obligation]).steps.find(s=>s.id==='T4').finding
  const received={...dropped.detail.restore[0],kind:'received'}
  const repaired=transfer([obligation,received]).steps.find(s=>s.id==='T3').finding
  const labelOnly=transfer([obligation,{...received,topic:undefined}]).steps.find(s=>s.id==='T4').finding
  const omitted=transfer([obligation,{...received,clauses:received.clauses.slice(1)}]).steps.find(s=>s.id==='T4').finding
  const premature=transfer([obligation,{...received,disposition:'exclude',reason:'任务没有提到授权'}]).steps.find(s=>s.id==='T3').finding
  const current={input:'手工录入、本期不做扫描来自用户原话。开通规则来自关系扩展。',state:obligation.disposition,
    reason:obligation.reason,scope:'录入方式与使用场景是两个维度。不能由手工录入推断适用或排除登记、开通中的任一个。',
    comparison:'save 和 open 是两个分别假定场景已明确的对照，均不代表当前任务的范围决定。'}
  return {...report,current,source:basis,content:page.content,references:page.evidence,matrix,paths,scopeCases,dropped,repaired,premature,labelOnly,omitted,
          handoff:{target,snapshot,obligation,received,unresolved:report.gaps}}
}

// Supply the agent with scoped decisions, not internal condition hits that look like search results.
export function brief(report){
  const {request,retrieval,snapshot,status,current,scopeCases,source,handoff,gaps}=report
  if(!handoff)return {request,retrieval,snapshot,status,gaps}
  const scenarios=Object.values(scopeCases).filter(x=>x.mode==='hypothesis')
  return {
    question:request.question,snapshot,status,
    retrieval:{...retrieval,meaning:'direct 是直接检索结果，related 由关系扩展获得。两者均不代表已确认适用。'},
    current,
    conditionalRows:{basis:report.source.ref,scope:'以下内容仅解释支付开通路径，不代表已确认本期进入该路径。',rows:report.matrix},
    evidence:{paths:report.paths.detail.paths,locators:report.paths.basis,requested:source.ref,
      material:'同版本共享规则阅读页。所列引用分别说明各自支持的范围，没有直接读取原始源码。',
      references:report.references,content:report.content},
    hypotheticalOnly:scenarios.map(x=>({assume:x.values.scenario,applicability:x.signal})),
    transition:{directOnly:report.dropped.signal,labelOnly:report.labelOnly.signal,omittedClause:report.omitted.signal,
      restored:report.repaired.signal,forcedClosure:report.premature.signal},
    handoff
  }
}
