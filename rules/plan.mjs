// A host or an adapter binds the task and events. Model suggestions only expand a read plan.
import {describe,evaluate,next,groupReferrals} from './index.mjs'
import {requirements} from './modeling.mjs'
import {dict,field,requireData} from './shared.mjs'

const group=(letter,numbers)=>[...numbers].map(i=>'CQ-'+letter+i)
export const goals={
  terms:group('A','1245'),
  capability:[...group('A','3'),...group('B','12')],
  responsibilities:group('B','345'),
  lifecycle:group('C','12345'),
  applicability:[...group('B','1'),...group('D','12345')],
  evidence:group('E','12345'),
  decisions:group('F','12345'),
  design:group('G','12345'),
  impact:group('H','12345'),
  organization:group('I','12345'),
  alternatives:[...group('J','12345'),'T8'],
  experience:group('K','12345'),
  audit:[...group('L','12345'),'T7'],
  metric:group('M','12345'),
  policy:group('N','12345'),
  operation:group('O','12345'),
  reconstruction:group('P','12345')
}
export const events={
  new_investigation:['T1','T6'],
  changed_scope:['T2','CQ-D2'],
  transfer:['T3','T4'],
  incomplete:['T5','CQ-E4'],
  changing_source:['CQ-F3','CQ-F4','CQ-P1'],
  corrected:['CQ-P5','T10'],
  new_audience:['CQ-N3','T9'],
  new_proposal:['CQ-P4','T8'],
  loss_detected:['CQ-L4','T4'],
  cross_scope:['T7','CQ-I5']
}

export function plan({goals:requested=[],events:observed=[],suggestions=[]}){
  const chosen=new Map()
  function include(id,source){
    if(!chosen.has(id))chosen.set(id,[])
    if(!chosen.get(id).includes(source))chosen.get(id).push(source)
  }
  function add(input,registry,prefix){
    for(const key of input){
      if(!Object.hasOwn(registry,key))throw Error('Unknown '+prefix)
      for(const id of registry[key])include(id,prefix+':'+key)
    }
  }
  add(observed,events,'event')
  add(requested,goals,'goal')
  if(!chosen.size)add(['new_investigation'],events,'event')
  add(suggestions,goals,'proposal')
  return [...chosen].map(([id,reasons])=>({id,title:describe(id).title,reasons}))
}

export function guide(id){
  const {title,forms,record,inputs,compute,assist,missing,review,check}=describe(id)
  return {id,title,forms,record,inputs,check,compute,assist,missing,review}
}

// The task has to name the material decisions. Mere search hits never become mandatory.
// A comparison run (a hypothetical input) is not accepted as the current scope.
export function pendingFor(finding,required){
  if(finding.mode!=='current'||finding.question!=='CQ-D2'||finding.signal!=='conditions_missing')return []
  const uncovered=finding.detail.open
  const items=[]
  for(const r of required){
    if(r.question!==finding.question||r.scope!==finding.scope||r.snapshot!==finding.snapshot||
       r.subject!==finding.subject||!r.decision||!r.owner)continue
    const row=uncovered.find(x=>x.id===r.decision)
    const basis=finding.basis.find(x=>x.ref===row?.ref)
    if(!basis)continue
    items.push({kind:'required',id:row.id,basis:basis.locator,version:finding.snapshot,owner:r.owner,
      topic:row.effect,unresolved:[...row.need],clauses:r.clauses?.slice(),
      disposition:'pending',reason:'尚缺 '+row.need.join('、')+'。不得直接采用或排除。'})
  }
  return items
}

// Read-only batch execution. One scope, subject and comparison snapshot per batch.
// Incomplete questions stay visible. Unscheduled observations cannot silently change the plan.
export function runPlan({scope,subject,snapshot,goals=[],events=[],suggestions=[]},inputs,task={}){
  requireData(dict(inputs))
  const selected=plan({goals,events,suggestions})
  const records=selected.map(({id,reasons})=>{
    const input=field(inputs,id)??{observations:[]}
    const finding=evaluate(id,{scope,subject,snapshot,observations:input.observations,context:input.context})
    return {id,reasons,finding}
  })
  const steps=records.map(record=>{
    const {finding,id}=record
    const follow=next(finding,{...task,sources:field(task.sourcesByQuestion??{},id)??[]})
    const noteRequest=(finding.basis.length && !['restrict','refresh'].includes(follow.kind)) ?
      {question:id,scope,subject,snapshot,ask:describe(id).assist,allowedRefs:finding.basis.map(b=>b.ref)} : null
    return {...record,follow,noteRequest}
  })
  return {requirements:requirements(steps.map(s=>s.id)),steps,referrals:groupReferrals(steps.map(s=>s.follow))}
}
