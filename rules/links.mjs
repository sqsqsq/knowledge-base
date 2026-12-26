import {active,compareScalar,conflict,dict,keyed,known,missing,out,partial,requireData,scalar,text,unique} from './shared.mjs'

function identify(ctx,rows){
  if(rows.length!==2)return missing('pair_required')
  const [a,b]=rows
  if(!rows.every(r=>text(r.space)&&text(r.key)))return missing('key_missing')
  if(rows.some(r=>('from' in r||'until' in r)&&!active(r,ctx.at)))return missing('identity_period_unknown')
  const canonical=compareScalar(a.canonical,b.canonical)
  if(a.space!==b.space){
    if(canonical===null)return missing('cross_source_unmapped')
    return out(canonical?'same_canonical':'distinct_canonical')
  }
  if(a.key===b.key&&canonical===false)return conflict('key_collision')
  if(canonical===true)return out('same_canonical')
  return out(a.key===b.key?'same_source_key':'separate_keys')
}

function choose(ctx,rows,args,check){
  const candidates=[],uncertain=[]
  keyed(rows)
  for(const row of rows){
    const comparisons=args.filter(k=>scalar(ctx[k])).map(k=>compareScalar(row[k],ctx[k]))
    if(comparisons.includes(false))continue
    if(comparisons.includes(null)||!scalar(row.value))uncertain.push(row.id)
    else candidates.push({id:row.id,value:row.value})
  }
  const options=unique(candidates.map(x=>x.value))
  const detail={candidates,uncertain}
  if(uncertain.length)return partial('unverified_option',detail)
  if(!options.length)return missing('not_found',detail)
  if(options.length>1)return check.multiple==='set'?out('option_set',detail):out('alternatives',detail,'ambiguous')
  return out('one_meaning',detail)
}

function path(ctx,rows,steps){
  requireData(text(ctx.start)&&steps.length>0)
  const adjacency=new Map()
  for(const r of rows){
    requireData([r.from,r.to,r.rel].every(text))
    for(const [rel,from,to] of [[r.rel,r.from,r.to],['-'+r.rel,r.to,r.from]]){
      const key=JSON.stringify([rel,from])
      if(!adjacency.has(key))adjacency.set(key,[])
      adjacency.get(key).push({to,ref:r._ref})
    }
  }
  let current=[{via:[ctx.start],refs:[]}]
  const breaks=[]
  // Fixed paths keep all witnesses. For a repeated edge expand each vertex only once.
  for(const [i,step] of steps.entries()){
    const recur=step.endsWith('+')
    requireData(!recur||i===steps.length-1)
    const relation=recur?step.slice(0,-1):step
    const queue=[...current],next=[],queued=new Set(current.map(item=>item.via.at(-1)))
    for(const item of queue){
      const from=item.via.at(-1)
      const outgoing=adjacency.get(JSON.stringify([relation,from]))??[]
      if(!outgoing.length&&(!recur||item.refs.length===i))breaks.push({from,relation})
      for(const {to,ref} of outgoing){
        if(item.via.includes(to))continue
        const witness={via:[...item.via,to],refs:[...item.refs,ref]}
        next.push(witness)
        if(recur&&!queued.has(to)){
          queued.add(to)
          queue.push(witness)
        }
      }
    }
    current=next
  }
  const detail={paths:current,breaks}
  return current.length?out('witnessed_paths',detail):missing('no_path_observed',detail)
}

function impact(ctx,rows){
  requireData(Array.isArray(ctx.changed)&&ctx.changed.length&&ctx.changed.every(text))
  const edges=new Map()
  for(const r of rows){
    requireData(text(r.input)&&text(r.dependent))
    if(!edges.has(r.input))edges.set(r.input,[])
    edges.get(r.input).push(r)
  }
  const affected=new Set(ctx.changed),witnesses=[]
  for(const name of affected){
    for(const r of edges.get(name)??[]){
      if(affected.has(r.dependent))continue
      affected.add(r.dependent)
      witnesses.push({from:name,to:r.dependent,ref:r._ref})
    }
  }
  const remaining=unique(rows.map(r=>r.dependent)).filter(x=>!affected.has(x))
  const detail={witnesses,unreached:remaining}
  return witnesses.length?out('recheck',detail):missing('no_known_dependent',detail)
}

function lineage(ctx,rows){
  const index=keyed(rows), memo=new Map()
  const unresolved=new Set(), originals=new Set()
  // Walk only the requested citations. A missing parent is not a new root.
  function visit(id,chain){
    if(chain.has(id)){unresolved.add(id);return []}
    if(memo.has(id))return memo.get(id)
    const r=index.get(id)
    if(!r||!Array.isArray(r.parents)){unresolved.add(id);return []}
    if(!r.parents.length){
      if(!text(r.event)){unresolved.add(id);return []}
      originals.add(r.event)
      return [r.event]
    }
    const roots=unique(r.parents.flatMap(p=>visit(p,new Set([...chain,id]))))
    memo.set(id,roots)
    return roots
  }
  requireData(Array.isArray(ctx.citations)&&ctx.citations.length&&ctx.citations.every(text))
  const witnesses=ctx.citations.map(id=>({id,events:visit(id,new Set())}))
  const detail={events:[...originals],witnesses,unresolved:[...unresolved]}
  if(unresolved.size)return partial('origin_unknown',detail)
  return out(originals.size===1?'one_origin':'multiple_origins',detail)
}

function coverage(ctx,rows){
  // Expected rows come from an independent inventory. The KB must not supply its own denominator.
  const expected=new Set(),found=new Set(),excluded=new Map()
  for(const r of rows){
    requireData(text(r.item))
    if(r.kind==='expect'&&text(r.inventory))expected.add(r.item)
    else if(r.kind==='found')found.add(r.item)
    else if(r.kind==='exclude'&&text(r.reason))excluded.set(r.item,r.reason)
    else return missing('inventory_unverified')
  }
  if(!expected.size)return missing('inventory_missing')
  const absent=[...expected].filter(x=>!found.has(x)&&!excluded.has(x))
  const extra=[...found].filter(x=>!expected.has(x))
  const opposed=[...found].filter(x=>excluded.has(x))
  const detail={absent,extra,excluded:[...excluded],opposed,expected:expected.size}
  if(opposed.length)return conflict('scope_conflict',detail)
  return absent.length||extra.length?partial('coverage_gap',detail):out('listed_scope_covered',detail)
}

function stages(ctx,rows,order){
  // One item and one expected value (or stage-specific comparisons) per probe.
  const wanted=ctx.expected
  const index=keyed(rows,'stage')
  let lastMatch=null
  for(const stage of order){
    const expected=dict(wanted)?wanted[stage]:wanted
    const r=index.get(stage)
    const detail={lastMatch,stage}
    if(!r||!known(r.value)||!scalar(expected))return missing('unobserved_stage',detail)
    if(r.value!==expected)return out('first_difference',{...detail,expected,actual:r.value},'partial')
    lastMatch=stage
  }
  return out('observed_end_to_end',{lastMatch})
}

function cite(ctx,rows){
  requireData(text(ctx.claim))
  const refs=[],gaps=[]
  for(const r of rows.filter(r=>r.claim===ctx.claim)){
    if(!text(r.edition)||(ctx.edition&&ctx.edition!==r.edition))gaps.push('edition')
    else if(!['passage','table_row','observation'].includes(r.form)||!text(r.excerpt))gaps.push('excerpt')
    else refs.push(r._ref)
  }
  const detail={refs,gaps:unique(gaps)}
  if(!refs.length)return missing('no_verified_excerpt',detail)
  return gaps.length?partial('some_excerpts',detail):out('located',detail)
}

export const links={identify,choose,path,impact,lineage,coverage,stages,cite}
