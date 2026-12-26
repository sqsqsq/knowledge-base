/**
 * Pure reference implementation. The host owns scope, versions and observations.
 * An agent can submit a note, never an observation, a priority or a permission.
 */
import catalog from './catalog.json' with {type:'json'}
import {conditions} from './conditions.mjs'
import {links} from './links.mjs'
import {comparison} from './comparison.mjs'
import {dict,missing,partial,requireData,text,unique} from './shared.mjs'

const checks={...conditions,...links,...comparison}
export const operations=Object.keys(checks)
export const ids=Object.keys(catalog)

/**
 * @typedef {{question:string,scope:string,snapshot:string,subject:string,decision:string,outcomes?:string[]}} Obligation
 * @typedef {{intent?:string,dependencies?:Obligation[],sources?:string[],attempted?:string[]}} Task
 * @typedef {{source?:string,attempt?:string,decisions?:string[],owner?:string,when?:string}} ActionDetails
 */
export function describe(id){
  if(!Object.hasOwn(catalog,id))throw Error('Unknown question ID')
  return structuredClone(catalog[id])
}

export function evaluate(id,packet){
  const {check}=describe(id)
  const {scope,snapshot,subject,observations,context={}}=packet
  requireData(text(scope)&&text(snapshot)&&text(subject)&&Array.isArray(observations)&&dict(context))
  const base={question:id,scope,snapshot,subject,op:check.op}
  const gaps=new Set(), rows=[], basis=[], seen=new Set()
  const limited=(state,signal)=>({...base,state,signal,detail:{},basis:[],limitations:[]})
  for(const r of observations){
    if(!dict(r))return limited('unknown','invalid_input')
    if(r.status!=='available'){
      gaps.add(['denied','failed','missing','unverified','stale','unchecked'].includes(r.status)?r.status:'unverified')
      continue
    }
    if(r.scope!==scope){gaps.add('denied');continue}
    if(r.snapshot!==snapshot){gaps.add('stale');continue}
    if(!text(r.ref)||!text(r.locator)||!dict(r.data)||seen.has(r.ref))return limited('unknown','invalid_input')
    seen.add(r.ref)
    basis.push({ref:r.ref,locator:r.locator})
    rows.push({...r.data,_ref:r.ref})
  }
  const limitations=[...gaps].sort()
  if(!rows.length){
    const signal=['denied','stale','failed','unverified','unchecked','missing'].find(x=>gaps.has(x))??'unchecked'
    return {...limited(['denied','failed','stale'].includes(signal)?signal:'unknown',signal),limitations}
  }
  // Incomplete material cannot clear an authorization, settle a priority, or yield an unqualified rate.
  if(gaps.size&&['permit','adopt','resolve','rate','patch'].includes(check.op))
    return {...limited(gaps.has('denied')?'denied':'unknown','incomplete_input'),limitations}
  let finding
  try {
    finding=checks[check.op](context,rows,check.args??[],check)
  } catch(error) {
    if(!(error instanceof TypeError))throw error
    finding=missing('invalid_input')
  }
  if(finding.state==='denied')return limited('denied',finding.signal)
  if(gaps.size)finding=partial('limited_scope',{local:finding,restriction:'visible_observations_only'})
  return {...base,...finding,basis,limitations}
}

// A thin, allowlisted AI contribution. Text remains a proposal even with valid citations.
export function attachNote(result,note){
  if(!dict(note)||Object.keys(note).some(k=>!['question','snapshot','subject','scope','refs','text'].includes(k))||
      ['question','snapshot','subject','scope'].some(k=>result[k]!==note[k])||!text(note.text)||
      !Array.isArray(note.refs)||!note.refs.length||!note.refs.every(ref=>result.basis.some(b=>b.ref===ref)))
    return {result,annotation:null,issue:'unsupported_note'}
  return {result,annotation:{kind:'proposal',refs:unique(note.refs),text:note.text}}
}

// The caller supplies actual task dependencies, not an AI estimate of urgency.
// A new source revision changes its key. Re-running identical attempts is unnecessary.
/** @param {ReturnType<typeof evaluate>} result @param {Task} task */
export function next(result,task={}){
  const card=describe(result.question)
  const {state,subject,snapshot,scope,question}=result
  const base={question,subject,scope,snapshot}
  /** @param {string} kind @param {string} reason @param {ActionDetails} extra */
  const action=(kind,reason,extra={})=>({...base,kind,reason,...extra})
  if(state==='denied'||result.limitations.includes('denied'))return action('restrict','permission')
  if(state==='stale'||result.limitations.includes('stale'))return action('refresh','snapshot')
  const required=(task.dependencies??[]).filter(d=>d.question===question&&d.subject===subject&&
    d.scope===scope&&d.snapshot===snapshot&&text(d.decision))
  const trigger=card.review.trigger
  const pending=state!=='observed'
  const userChoice=state==='ambiguous'||result.detail.different?.length>0||result.signal==='recheck'||
    result.detail.paths?.length>1||result.signal==='conditions_missing'
  const ambiguous=trigger==='clarify'&&userChoice&&
    required.some(d=>Array.isArray(d.outcomes)&&unique(d.outcomes.filter(text)).length>1)
  const attempt=JSON.stringify([scope,snapshot,subject,question])
  if(pending||ambiguous){
    const source=(task.sources??[]).find(s=>text(s)&&!(task.attempted??[]).includes(JSON.stringify([attempt,s])))
    if(source)return action('investigate',card.missing,{source,attempt:JSON.stringify([attempt,source])})
    if(state==='failed'||result.signal==='invalid_input'||result.limitations.length)
      return action('retain',card.missing)
  }
  if(required.length && trigger!=='none'){
    const decisions=unique(required.map(d=>d.decision))
    const caseInfo={decisions,owner:card.review.owner,when:card.review.when}
    if(trigger==='mandate'&&task.intent==='request_authorization')
      return action('refer','authorization',caseInfo)
    if(task.intent==='deliver'){
      if(ambiguous)
        return action('clarify','different_outcomes',caseInfo)
      if(trigger==='conflict'&&state==='conflict')
        return action('refer','opposed_results',caseInfo)
    }
  }
  return pending?action('retain',card.missing):action('use_observation',result.signal)
}

export function groupReferrals(actions){
  const groups=new Map()
  for(const a of actions.filter(r=>r.kind==='refer'||r.kind==='clarify')){
    const key=JSON.stringify([a.scope,a.snapshot,a.subject,a.question,a.reason,a.owner])
    const g=groups.get(key)??{...a,decisions:[]}
    g.decisions=unique([...g.decisions,...a.decisions])
    groups.set(key,g)
  }
  return [...groups.values()]
}
