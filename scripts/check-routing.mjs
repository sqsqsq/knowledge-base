import assert from 'node:assert/strict'
import {ids,describe,evaluate,next,groupReferrals,attachNote} from '../rules/index.mjs'
import {goals,events,plan,guide,runPlan} from '../rules/plan.mjs'
import {requirements,forms,diagnose} from '../rules/modeling.mjs'
import {packet} from '../examples/judgment/input.mjs'
import {pairs} from '../examples/judgment/cases.mjs'

const all=plan({goals:Object.keys(goals),events:Object.keys(events)})
assert.deepEqual(new Set(all.map(x=>x.id)),new Set(ids))
assert.equal(all.length,ids.length)
assert.throws(()=>plan({goals:['fake']}))
assert.deepEqual(plan({}).map(x=>x.id),['T1','T6'])
const chosen=plan({goals:['applicability'],events:['transfer','changed_scope'],suggestions:['terms']})
assert.equal(chosen.find(x=>x.id==='CQ-D2').reasons.length,2)
assert(chosen.some(x=>x.id==='T4'&&x.reasons.includes('event:transfer')))
assert(!Object.hasOwn(guide('CQ-D2'),'contrast'))
assert.deepEqual(new Set(requirements(ids).map(x=>x.form)),new Set(Object.keys(forms)))
const reqs=requirements(['CQ-B1','CQ-D1','T4'])
assert.deepEqual(reqs.find(r=>r.form==='link').neededBy,['CQ-B1','CQ-D1'])
assert.deepEqual(reqs.find(r=>r.form==='evidence').neededBy,['CQ-B1','CQ-D1','T4'])

const two={id:'CQ-D1',reference:['skip','send'],extracted:['skip','send']}
const sameLink={meaning:['uses','uses']}
const rule={meaning:['state=A','state=B'],replay:['skip','send']}
const encodings={link:sameLink,rule}
assert.equal(diagnose({...two,reference:['skip','skip'],encodings}).action,'need_contrast')
assert.equal(diagnose({...two,extracted:['skip','skip'],encodings}).action,'check_extraction')
assert.equal(diagnose({...two,encodings:{link:sameLink}}).action,'try_remaining')
assert.equal(diagnose({...two,encodings}).action,'reuse_existing')
assert.equal(diagnose({...two,encodings,consumed:['send','send']}).action,'check_downstream')
assert.equal(diagnose({...two,encodings:{link:sameLink,rule:{...rule,replay:['send','send']}}}).action,'check_interpretation')
assert.equal(diagnose({...two,encodings:{link:sameLink,rule:{meaning:['present','present']}}}).action,'review_representation')
assert.equal(diagnose({...two,encodings,id:'T4'}).action,'check_workflow')

function of(id,which='second'){
  const variant=pairs[id][which]
  return evaluate(id,packet(variant.context,variant.rows))
}
function need(result,decision='design',intent='deliver',outcomes=[]){
  const {subject,scope,snapshot,question}=result
  return {intent,dependencies:[{subject,scope,snapshot,question,decision,outcomes}]}
}
const opposite=of('CQ-D4')
assert.equal(next(opposite).kind,'retain')
const delivery=need(opposite)
const job={...delivery,sources:['正文@1','例外@1'],attempted:[]}
for(const source of job.sources){
  const action=next(opposite,job)
  assert.equal(action.kind,'investigate')
  assert.equal(action.source,source)
  job.attempted.push(action.attempt)
}
assert.equal(next(opposite,job).kind,'refer')
assert.equal(next(opposite,{...job,sources:['正文@2']}).kind,'investigate')
assert.equal(next(opposite,need(opposite,'A','read')).kind,'retain')
const otherFrame=need(opposite)
otherFrame.dependencies[0].snapshot='older'
assert.equal(next(opposite,otherFrame).kind,'retain')
const ambiguity=of('CQ-A2')
assert.equal(next(ambiguity,need(ambiguity)).kind,'retain')
assert.equal(next(ambiguity,need(ambiguity,'A','deliver',['同结果','同结果'])).kind,'retain')
assert.equal(next(ambiguity,need(ambiguity,'A','deliver',['维修','客户'])).kind,'clarify')
const split=of('CQ-A5','first'), noTrace=of('CQ-A5','second')
assert.equal(next(split,need(split,'A','deliver',['东','西'])).kind,'clarify')
assert.equal(next(noTrace,need(noTrace,'A','deliver',['东','西'])).kind,'retain')
const mandate=of('CQ-E5')
assert.equal(next(mandate,need(mandate)).kind,'retain')
assert.equal(next(mandate,need(mandate,'采用','request_authorization')).kind,'refer')
const blocked=of('T9')
assert.equal(next(blocked,need(blocked,'A','request_authorization')).kind,'restrict')

// Different reports about the same pending business question can be reviewed once.
const referrals=Array.from({length:100},(_,i)=>next(opposite,need(opposite,'plan'+i)))
const groups=groupReferrals([...referrals,referrals[0],{...referrals[0],scope:'other'}])
assert.equal(groups.length,2)
assert.equal(groups[0].decisions.length,100)
assert.equal(groups[1].decisions.length,1)
const frame={subject:'example',scope:'training',snapshot:'s1',goals:['applicability']}
const input=pairs['CQ-D4'].second
const material={'CQ-D4':packet(input.context,input.rows)}
const desk=runPlan(frame,material,delivery)
assert.equal(desk.steps.length,6)
assert.equal(desk.referrals.length,1)
assert.equal(desk.steps.filter(s=>s.finding.signal==='unchecked').length,5)
assert.deepEqual(desk.steps.find(s=>s.id==='CQ-D4').noteRequest.allowedRefs,['r1','r2'])
assert(desk.steps.filter(s=>s.id!=='CQ-D4').every(s=>s.noteRequest===null))
const backfill=runPlan(frame,material,{...delivery,sourcesByQuestion:{'CQ-D4':['approval-list@2']}})
assert.equal(backfill.referrals.length,0)
assert.equal(backfill.steps.find(s=>s.id==='CQ-D4').follow.kind,'investigate')
assert.equal(runPlan({...frame,scope:'other'},material,delivery).steps.find(s=>s.id==='CQ-D4').noteRequest,null)

const opt=of('CQ-E1','first')
const note={question:opt.question,snapshot:opt.snapshot,scope:opt.scope,subject:opt.subject,refs:['r1'],text:'建议检查相反条款'}
assert.equal(attachNote(opt,note).annotation.kind,'proposal')
for(const patch of [{approved:true},{scope:'second'},{snapshot:'other'},{refs:['r9']},{type:'NewType'}]){
  const rejected=attachNote(opt,{...note,...patch})
  assert.equal(rejected.annotation,null)
  assert.deepEqual(rejected.result,opt)
}

const privateData='forbidden-visible-token'
for(const id of ids){
  const test=pairs[id].first
  const input=packet(test.context,test.rows)
  input.observations.push({status:'denied',data:{privateData},locator:privateData,ref:privateData})
  const selected=evaluate(id,input)
  assert(!JSON.stringify(selected).includes(privateData),id)
  assert(['partial','denied'].includes(selected.state),id)
  assert.equal(next(selected,need(selected,'release','request_authorization')).kind,'restrict')
}
const mismatch=packet({},[{claim:'Q',edition:'1',excerpt:privateData}])
mismatch.observations[0].snapshot='wrong'
assert.equal(next(evaluate('CQ-E1',mismatch)).kind,'refresh')
assert(!JSON.stringify(evaluate('CQ-E1',mismatch)).includes(privateData))
const c=describe('CQ-A1')
c.title='write through a copy'
assert.notEqual(describe('CQ-A1').title,c.title)
console.log('PASS: plan coverage, scoped human decisions, bounded rechecks, 100 grouped requests, untrusted notes, 90 partial visibility checks.')
