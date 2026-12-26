import {conflict,day,dict,keyed,missing,out,partial,requireData,scalar,text,unique} from './shared.mjs'

function compare(ctx,rows,keys){
  if(rows.length<2)return missing('comparison_missing')
  keyed(rows)
  const equal=[],different=[],unknown=[]
  for(const k of keys){
    const values=rows.map(row=>[row.id,row[k]])
    const visible=values.filter(([,v])=>scalar(v))
    if(visible.length<values.length)unknown.push({key:k,missing:values.filter(([,v])=>!scalar(v)).map(([id])=>id)})
    if(unique(visible.map(([,v])=>v)).length>1)different.push({key:k,values:visible})
    else if(visible.length===values.length)equal.push(k)
  }
  const detail={equal,different,unknown}
  if(unknown.length)return partial('incomplete_dimensions',detail)
  return out(different.length?'dimensions_differ':'aligned_dimensions',detail)
}

function delta(ctx,rows){
  const before=keyed(rows.filter(r=>r.side==='before'))
  const after=keyed(rows.filter(r=>r.side==='after'))
  if(!before.size||!after.size)return missing('comparison_missing')
  requireData(rows.every(r=>['before','after'].includes(r.side)&&scalar(r.value)))
  const added=[],removed=[],changed=[],retained=[]
  for(const [id,row] of before){
    if(!after.has(id))removed.push(id)
    else if(after.get(id).value===row.value)retained.push(id)
    else changed.push(id)
  }
  for(const id of after.keys())if(!before.has(id))added.push(id)
  const detail={added,removed,changed,retained}
  return out(added.length||removed.length||changed.length?'changed':'no_difference',detail)
}

function verify(ctx,rows){
  const checks=rows.filter(r=>r.kind==='expect'),runs=rows.filter(r=>r.kind==='run')
  if(!checks.length)return missing('no_expectations')
  keyed(checks)
  const absent=[],untested=[],otherVersion=[],failed=[],passed=[]
  for(const test of checks){
    requireData(text(test.version)&&scalar(test.expected))
    if(!text(test.test)){absent.push(test.id);continue}
    const executions=runs.filter(r=>r.test===test.test&&r.case===test.id)
    const matches=executions.filter(r=>r.version===test.version&&scalar(r.actual))
    if(!executions.length)untested.push(test.id)
    else if(!matches.length)otherVersion.push(test.id)
    else if(matches.some(r=>r.actual!==test.expected))failed.push(test.id)
    else passed.push(test.id)
  }
  const detail={absent,untested,otherVersion,failed,passed}
  if(failed.length)return out('failed_observation',detail)
  if(absent.length||untested.length||otherVersion.length)return partial('unverified_cases',detail)
  return out('verified_cases',detail)
}

function threshold(ctx,rows){
  const goals=rows.filter(r=>r.kind==='goal')
  if(goals.length!==1)return missing('ambiguous_goal')
  const g=goals[0], keys=['target','metric','unit','window']
  requireData(keys.every(k=>text(g[k]))&&Number.isFinite(g.value)&&['<=','>=','<','>'].includes(g.comparator))
  const points=rows.filter(r=>r.kind==='measure'&&keys.every(k=>r[k]===g[k])&&Number.isFinite(r.value))
  if(!points.length)return missing('no_comparable_measurement')
  const limit=g.value
  const failing=points.filter(p=>!({'<':p.value<limit,'>':p.value>limit,'<=':p.value<=limit,'>=':p.value>=limit}[g.comparator]))
  return out(failing.length?'outside_target':'within_target',{points:points.map(p=>p._ref),failed:failing.map(p=>p._ref)})
}

function experiment(ctx,rows){
  requireData(text(ctx.factor))
  const changed=[],steady=[],uncontrolled=[]
  keyed(rows)
  for(const r of rows){
    requireData(dict(r.before)&&dict(r.after))
    const keys=unique([...Object.keys(r.before),...Object.keys(r.after)])
    if(!keys.includes(ctx.factor)||!scalar(r.resultBefore)||!scalar(r.resultAfter)||
      keys.some(k=>!scalar(r.before[k])||!scalar(r.after[k])||
        (k===ctx.factor?r.before[k]===r.after[k]:r.before[k]!==r.after[k]))){
      uncontrolled.push(r.id)
    }else (r.resultBefore===r.resultAfter?steady:changed).push(r.id)
  }
  const detail={changed,steady,uncontrolled}
  if(uncontrolled.length)return partial('confounded',detail)
  if(!changed.length||!steady.length)return partial('need_contrast',detail)
  return out('contrast_observed',detail)
}

function rate(ctx,rows){
  requireData(text(ctx.metric)&&text(ctx.unit))
  const cutoff=day(ctx.cutoff)
  const points=rows.filter(x=>x.metric===ctx.metric&&x.unit===ctx.unit&&x.cutoff===cutoff)
  if(!points.length)return missing('no_current_data')
  const buckets=new Map()
  for(const point of points){
    if(!text(point.item)||!['count','miss','outside'].includes(point.bucket))return missing('incomplete_data')
    const old=buckets.get(point.item)
    if(old&&old!==point.bucket)return conflict('counting_conflict')
    buckets.set(point.item,point.bucket)
  }
  const included=[...buckets.values()].filter(v=>v!=='outside')
  const numerator=included.filter(x=>x==='count').length, denominator=included.length
  const detail={numerator,denominator,cutoff,unit:ctx.unit}
  if(!denominator)return missing('empty_denominator',detail)
  return out('computed_sample',{...detail,ratio:numerator/denominator})
}

function rank(ctx,rows){
  requireData(Number.isSafeInteger(ctx.limit)&&ctx.limit>0)
  const groups=new Map()
  for(const r of rows){
    requireData(text(r.issue)&&text(r.decision)&&['blocks','affects'].includes(r.link))
    if(!groups.has(r.issue))groups.set(r.issue,{issue:r.issue,affected:new Set(),blocked:new Set()})
    const group=groups.get(r.issue)
    group.affected.add(r.decision)
    if(r.link==='blocks')group.blocked.add(r.decision)
  }
  const order=[...groups.values()].map(g=>({issue:g.issue,blocked:g.blocked.size,count:g.affected.size,decisions:[...g.affected]}))
    .sort((a,b)=>b.blocked-a.blocked||b.count-a.count||a.issue.localeCompare(b.issue,'en'))
  return out('ranked',{chosen:order.slice(0,ctx.limit),remaining:order.slice(ctx.limit)})
}

function patch(ctx,rows){
  const clauses=new Map()
  const skipped=[]
  const sorted=rows.slice().sort((a,b)=>a.sequence-b.sequence)
  if(!sorted.some(x=>x.action==='base'))return missing('baseline_missing')
  const seen=new Set()
  for(const r of sorted){
    requireData(Number.isSafeInteger(r.sequence)&&text(r.clause)&&text(r.version)&&['base','add','replace','retire'].includes(r.action))
    if(r.action!=='retire')requireData(scalar(r.value))
    const slot=JSON.stringify([r.clause,r.sequence])
    if(seen.has(slot))return conflict('competing_patch',{clause:r.clause})
    seen.add(slot)
    if(r.from&&day(r.from)>day(ctx.at)){skipped.push(r.clause);continue}
    const previous=clauses.get(r.clause)
    if((r.action==='base'||r.action==='add')?previous:!previous||!text(r.replaces)||r.replaces!==previous.version)
      return conflict('baseline_mismatch',{clause:r.clause})
    if(r.action==='retire')clauses.delete(r.clause)
    else clauses.set(r.clause,{version:r.version,value:r.value})
  }
  return out('rebuilt',{current:Object.fromEntries(clauses),future:skipped})
}

function overlay(ctx,rows){
  const base=keyed(rows.filter(r=>r.plan==='base'))
  if(!base.size)return missing('baseline_missing')
  requireData(Array.isArray(ctx.sequence)&&ctx.sequence.length&&rows.every(r=>scalar(r.value)))
  const initial=Object.fromEntries([...base].map(([k,r])=>[k,r.value]))
  const visits=[]
  for(const plan of ctx.sequence){
    const overrides=rows.filter(r=>r.plan===plan)
    if(!overrides.length)return missing('unknown_plan')
    keyed(overrides)
    visits.push({plan,values:{...initial,...Object.fromEntries(overrides.map(r=>[r.id,r.value]))}})
  }
  return out('isolated_views',{visits,baseline:initial})
}

// Missing decisions are not equivalent to an exclusion. Never accept a closure from summary text.
function handoff(ctx,rows){
  const required=keyed(rows.filter(r=>r.kind==='required'))
  if(!required.size)return missing('no_required_inventory')
  const received=rows.filter(r=>r.kind==='received')
  const missingItems=[],invalid=[],preserved=[],unbound=[]
  const observed=keyed(received)
  for(const [id,source] of required){
    const row=observed.get(id)
    if(!row){missingItems.push(id);continue}
    if(!text(source.basis)||row.basis!==source.basis||!text(source.version)||row.version!==source.version||
       (text(source.topic)&&row.topic!==source.topic)||
       (source.clauses?.length&&(!Array.isArray(row.clauses)||row.clauses.length!==source.clauses.length||
         source.clauses.some((ref,i)=>!text(ref)||row.clauses[i]!==ref)))||
       (row.disposition==='pending' && source.unresolved?.some(key=>!Array.isArray(row.unresolved)||!row.unresolved.includes(key)))||
       !['use','exclude','pending'].includes(row.disposition)||!text(row.reason)||
       (row.disposition==='pending'&&(!text(row.owner)||(source.owner&&row.owner!==source.owner)))){
      invalid.push(id);continue
    }
    if(source.disposition==='pending'&&row.disposition!=='pending'&&!rows.some(d=>d.kind==='decision'&&
          d.id===id&&d.version===row.version&&d.basis===row.basis&&d.disposition===row.disposition&&
          text(source.owner)&&d.owner===source.owner)){
      invalid.push(id);continue
    }
    preserved.push(id)
  }
  for(const id of observed.keys())if(!required.has(id))unbound.push(id)
  const restore=[...missingItems,...invalid].map(id=>{
    const r=required.get(id)
    return {id,version:r.version,basis:r.basis,owner:r.owner,reason:r.reason,topic:r.topic,
      unresolved:r.unresolved?.slice(),clauses:r.clauses?.slice(),disposition:'pending'}
  })
  const detail={missingItems,invalid,preserved,unbound,restore}
  if(invalid.length||missingItems.length||unbound.length)return partial('handoff_gap',detail)
  return out('handoff_preserved',detail)
}
export const comparison={compare,delta,verify,threshold,experiment,rate,rank,patch,overlay,handoff}
