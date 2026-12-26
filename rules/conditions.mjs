import {active,conflict,day,dict,field,interval,keyed,known,list,matchFields,missing,out,partial,requireData,scalar,text,unique} from './shared.mjs'

function evaluate(condition,values,at){
  const {missingKeys,different}=matchFields(condition.when,values)
  if('from' in condition||'until' in condition){
    const ok=active(condition,at)
    if(ok===null)missingKeys.push('effective_time')
    if(ok===false)different.push('effective_time')
  }
  return {missingKeys,different}
}

// A non-match needs a known, incompatible dimension. Missing a required value is not a negative.
function partition(ctx,rows,check={}){
  const hit=[],excluded=[],open=[]
  const rules=rows.filter(r=>!('over' in r))
  requireData(dict(ctx.values)&&rules.length)
  keyed(rules)
  for(const row of rules){
    requireData(text(row.effect))
    const {different,missingKeys}=evaluate(row,ctx.values,ctx.at)
    for(const name of check.required??[])if(!scalar(field(ctx.values,name)))missingKeys.push(name)
    for(const name of check.bound??[])if(!Object.hasOwn(row.when,name))missingKeys.push('scope.'+name)
    if(check.dated&&(!text(row.from)||!text(ctx.at)))missingKeys.push('effective_time')
    if(different.length)excluded.push({id:row.id,because:different})
    else if(missingKeys.length)open.push({id:row.id,need:unique(missingKeys),effect:row.effect,ref:row._ref})
    else hit.push({id:row.id,effect:row.effect})
  }
  return {hit,excluded,open}
}
function match(ctx,rows,args,check){
  const detail=partition(ctx,rows,check)
  if(detail.open.length)return partial('conditions_missing',detail)
  return out(detail.hit.length?'applicable':'excluded',detail)
}

function resolve(ctx,rows,args=[],check={}){
  if(check.observe){
    // A default value or a supplied assumption cannot stand in for the named runtime observation.
    const {kind,key,field:name}=check.observe
    const values={...ctx.values}
    delete values[name]
    const subject=field(values,key)
    const samples=rows.filter(r=>r.kind===kind&&scalar(subject)&&r[key]===subject&&
      text(ctx.at)&&text(r.observed)&&day(r.observed)===day(ctx.at))
    rows=rows.filter(r=>r.kind!==kind)
    if(samples.length && samples.every(s=>scalar(s[name]))){
      const distinct=unique(samples.map(r=>r[name]))
      if(distinct.length===1)values[name]=distinct[0]
      else return conflict('competing_observations',{refs:samples.map(s=>s._ref)})
    }
    ctx={...ctx,values}
  }
  const result=partition(ctx,rows,check)
  const ids=new Set(result.hit.map(x=>x.id))
  const removed=new Set(),orders=[]
  // Only a separate, scoped precedence record may supersede an applicable clause.
  for(const edge of rows.filter(r=>'over' in r)){
    requireData(text(edge.over)&&text(edge.under)&&text(edge.authority))
    if(!ids.has(edge.over)||!ids.has(edge.under))continue
    const test=evaluate(edge,ctx.values,ctx.at)
    if(test.different.length)continue
    if(test.missingKeys.length)return partial('priority_unknown',result)
    removed.add(edge.under)
    orders.push([edge.over,edge.under])
  }
  const choices=result.hit.filter(x=>!removed.has(x.id))
  const effects=unique(choices.map(x=>x.effect))
  const detail={...result,orders,choices}
  if(orders.length){
    const remaining=new Set(ids)
    while(remaining.size){
      const roots=[...remaining].filter(id=>!orders.some(([a,b])=>b===id && remaining.has(a)))
      if(!roots.length)return conflict('priority_cycle',detail)
      for(const id of roots)remaining.delete(id)
    }
  }
  if(result.open.length)return partial('conditions_missing',detail)
  if(!choices.length)return missing('uncovered',detail)
  if(effects.length>1)return conflict('incompatible_effects',detail)
  return out('determined',{...detail,effect:effects[0]})
}

function matrix(ctx,rows){
  // Enumerate only an independently supplied domain of reachable points.
  if(!Array.isArray(ctx.points)||!ctx.points.length)return missing('domain_missing')
  const tests=ctx.points.map(values=>({values,...resolve({values,at:ctx.at},rows)}))
  if(tests.some(t=>t.state==='conflict'))return conflict('overlap',{tests})
  if(tests.some(t=>t.state!=='observed'))return partial('matrix_hole',{tests})
  return out('listed_points_covered',{tests})
}

function collide(ctx,rows){
  const clauses=rows.filter(r=>!('over' in r))
  if(clauses.length<2)return missing('comparison_missing')
  keyed(clauses)
  const witnesses=[], unresolved=[], covered=[]
  for(const [i,a] of clauses.entries()) for(const b of clauses.slice(i+1)){
    requireData([a,b].every(r=>text(r.subject)&&text(r.effect)&&dict(r.when)))
    if(a.subject!==b.subject||a.effect===b.effect)continue
    const wa=interval(a),wb=interval(b)
    if(!wa||!wb){unresolved.push([a.id,b.id]);continue}
    const start=wa[0]>wb[0]?wa[0]:wb[0],end=wa[1]<wb[1]?wa[1]:wb[1]
    if(start>=end)continue
    const values=Object.create(null)
    let intersects=true
    for(const key of unique([...Object.keys(a.when),...Object.keys(b.when)])){
      const va=list(Object.hasOwn(a.when,key)?field(a.when,key):field(b.when,key))
      const vb=list(Object.hasOwn(b.when,key)?field(b.when,key):field(a.when,key))
      requireData(va.length&&vb.length&&va.every(scalar)&&vb.every(scalar))
      const options=va.filter(x=>vb.includes(x))
      if(!options.length){intersects=false;break}
      values[key]=options
    }
    if(!intersects)continue
    const pair={ids:[a.id,b.id],from:start,until:end==='~'?null:end,values}
    const edges=rows.filter(r=>r.over===a.id&&r.under===b.id||r.over===b.id&&r.under===a.id)
    // Do not discard a whole overlap if a preference only covers part of it.
    const covering=edges.filter(e=>{
      if(!dict(e.when)||!text(e.authority))return false
      if('from' in e||'until' in e){
        const w=interval(e)
        if(!w||w[0]>start||w[1]<end)return false
      }
      return Object.entries(e.when).every(([k,allowed])=>values[k]?.every(v=>list(allowed).includes(v)))
    })
    if(covering.length && unique(covering.map(r=>r.over)).length===1 && covering.length===edges.length)covered.push(pair)
    else if(edges.length)unresolved.push(pair.ids)
    else witnesses.push(pair)
  }
  const detail={witnesses,unresolved,covered}
  if(witnesses.length)return conflict('overlap',detail)
  return unresolved.length?partial('overlap_unresolved',detail):out('no_collision_in_sample',detail)
}

function timeline(ctx,rows){
  const at=day(ctx.at)
  const buckets={active:[],future:[],expired:[],observations:[],proposals:[],unknown:[],later:[]}
  keyed(rows)
  for(const r of rows){
    if(!known(r.recorded)){buckets.unknown.push(r.id);continue}
    if(day(r.recorded)>day(ctx.knownAt??at)){buckets.later.push(r.id);continue}
    if(r.kind==='observation'){
      if(!known(r.observed))buckets.unknown.push(r.id)
      else if(day(r.observed)<=at)buckets.observations.push(r.id)
      else buckets.later.push(r.id)
      continue
    }
    if(r.kind==='proposal'){buckets.proposals.push(r.id);continue}
    if(r.kind!=='approved'||!interval(r)){buckets.unknown.push(r.id);continue}
    const bucket=active(r,at)?'active':r.from>at?'future':'expired'
    buckets[bucket].push(r.id)
  }
  if(buckets.unknown.length)return partial('time_unknown',buckets)
  return out(buckets.active.length?'effective':'no_effective_rule',buckets)
}

function adopt(ctx,rows){
  requireData([ctx.subject,ctx.version,ctx.unit].every(text))
  const matches=rows.filter(r=>r.subject===ctx.subject && r.version===ctx.version && r.unit===ctx.unit)
  const decisions=matches.filter(r=>r.kind==='adopt'||r.kind==='withdraw')
  if(decisions.some(r=>active(r,ctx.at)===null))return missing('decision_time_unknown')
  const current=decisions.filter(r=>active(r,ctx.at))
  if(!current.length)return missing('reference_only')
  const detail={decisions:current.map(r=>r.id)}
  if(unique(current.map(r=>r.kind)).length>1)return conflict('opposed_decisions',detail)
  return out(current[0].kind==='adopt'?'adoption_recorded':'withdrawal_recorded',detail)
}

// Checks recorded scope only. It never grants access, spends an exception, or reveals hidden resources.
function permit(ctx,rows){
  const dims=['action','item','purpose','audience']
  requireData(text(ctx.actor)&&dims.every(k=>text(ctx[k])))
  const roles=rows.filter(r=>r.kind==='role'&&r.actor===ctx.actor&&text(r.role)&&active(r,ctx.at))
  const matches=rows.filter(r=>['allow','deny'].includes(r.kind) && dims.every(k=>r[k]===ctx[k]) &&
    (r.actor===undefined||r.actor===ctx.actor) && (r.role===undefined||roles.some(a=>a.role===r.role)) &&
    (text(r.actor)||text(r.role)))
  if(matches.some(r=>r.kind==='deny'&&active(r,ctx.at)!==false))return out('restricted',{},'denied')
  const allowed=matches.filter(r=>r.kind==='allow'&&active(r,ctx.at)&&
    (r.limit===undefined || (Number.isInteger(r.limit)&&Number.isInteger(r.used)&&r.used>=0&&r.used<r.limit)))
  return allowed.length ? out('within_recorded_scope',{basis:allowed.map(r=>r.id)}) : missing('no_authority_evidence')
}

export const conditions={match,resolve,matrix,collide,timeline,adopt,permit}
