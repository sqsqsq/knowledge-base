// Question-by-question mechanical checks. No platform or language model is involved.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {ids,operations,describe,evaluate,next,groupReferrals,attachNote} from '../rules/index.mjs'
import {pairs} from '../examples/judgment/cases.mjs'
import {packet} from '../examples/judgment/input.mjs'

const source=readFileSync(new URL('../docs/competency-questions.md',import.meta.url),'utf8')
const required=[...source.matchAll(/^\| (CQ-[A-P]\d+|T\d+) \|/gm)].map(m=>m[1])
assert.deepEqual(ids,required)
assert.deepEqual(Object.keys(pairs),required)
assert.deepEqual(new Set(ids.map(id=>describe(id).check.op)),new Set(operations))
const forms=new Set(['object','field','link','rule','claim','decision','task','evidence'])
function verify(answer,test,label){
  assert.equal(answer.signal,test.signal,label+' '+JSON.stringify(answer))
  for(const [k,v] of Object.entries(test.detail))assert.deepEqual(answer.detail[k],v,label+' '+k)
  assert.equal(answer.basis.length,answer.state==='denied'?0:test.rows.length)
}
for(const id of ids){
  const {forms:used,title,record,inputs,compute,assist,missing,review,contrast}=describe(id)
  assert.ok(used.length&&used.every(x=>forms.has(x)),id)
  assert.ok(inputs.length>=3 && [title,record,...inputs,compute,assist,missing,contrast].every(x=>x.trim().length>0),id)
  assert(['none','conflict','clarify','mandate'].includes(review.trigger),id)
  if(review.trigger!=='none')assert(review.owner&&review.when,id)
  const pair=pairs[id], answers=[]
  for(const test of [pair.first,pair.second]){
    const input=packet(test.context,test.rows)
    const before=structuredClone(input)
    const answer=evaluate(id,input)
    assert.deepEqual(input,before)
    verify(answer,test,id)
    answers.push(answer)
    assert(!['refer','clarify'].includes(next(answer).kind),id+' routine question')
    // The model cannot approve material, mutate trusted fields or fabricate evidence.
    assert.equal(attachNote(answer,{...answer,approved:true}).annotation,null)
    assert.equal(attachNote(answer,{...answer,refs:['unknown'],text:'maybe'}).annotation,null)
  }
  assert.notDeepEqual(answers[0],answers[1],id+' change should matter')
  for(const [status,expected] of [['unchecked','unknown'],['denied','denied'],['stale','stale'],['failed','failed']]){
    const p=packet(pair.first.context,[{secret:'must-not-leak'}])
    p.observations[0].status=status
    const answer=evaluate(id,p)
    assert.equal(answer.state,expected,id)
    assert(!JSON.stringify(answer).includes('must-not-leak'))
    assert.equal(answer.basis.length,0)
  }
}
console.log('PASS:',ids.length,'question mappings,',operations.length,'operations,',ids.length*2,
  'mechanical outcomes and',ids.length*4,'missing/denied/stale/failed observations.')

// The same rule can be reached through two scopes. Do not lose the evidence for either one.
const shared=['开通','更换'].flatMap(scene=>[
  {from:scene,rel:'uses',to:'绑定'},{from:'共同要求',rel:'constrains',to:scene}
])
const reached=evaluate('CQ-D1',packet({start:'绑定'},shared))
assert.deepEqual(reached.detail.paths,[
  {via:['绑定','开通','共同要求'],refs:['r1','r2']},
  {via:['绑定','更换','共同要求'],refs:['r3','r4']}
])

// Unknown scope must never behave like an expressly shared rule.
const universal=[{id:'r',when:{},effect:'核实'}]
const offers=packet({goal:'预约',status:'已提供'},[
  {id:'a',goal:'预约',status:'已提供',value:'电话'},{id:'b',goal:'预约',status:'已提供',value:'窗口'}
])
assert.equal(evaluate('CQ-A3',offers).signal,'option_set')
assert.equal(evaluate('CQ-D2',packet({values:{}},universal)).signal,'applicable')
for(const id of ['CQ-D5','CQ-O2','CQ-H2','CQ-C3','CQ-B3','CQ-B5']){
  assert.equal(evaluate(id,packet({values:{}},universal)).signal,'conditions_missing')
}
const grant=structuredClone(pairs['CQ-D5'].first)
delete grant.rows[0].when.purpose
assert.equal(evaluate('CQ-D5',packet(grant.context,grant.rows)).signal,'conditions_missing')
for(const id of ['CQ-H2','CQ-O2']){
  const {context,rows}=structuredClone(pairs[id].first)
  const {key,field}=describe(id).check.observe
  const obs=rows.at(-1)
  context.values[field]=obs[field]
  const stale={...obs,observed:'2025-01-01'}
  const other={...obs,[key]:'other'}
  for(const change of [stale,other]){
    assert.equal(evaluate(id,packet(context,[rows[0],change])).signal,'conditions_missing')
  }
  assert.equal(evaluate(id,packet(context,[...rows,{...obs,[field]:'different'}])).signal,'competing_observations')
}
