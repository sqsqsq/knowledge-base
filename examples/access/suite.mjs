// A small stand-in for an existing design suite. No KB write access or working directory needed.
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'

const binary=fileURLToPath(new URL('./kb-access.mjs',import.meta.url))
export function access(request){
  const out=spawnSync(process.execPath,[binary],{input:JSON.stringify(request),encoding:'utf8',shell:false,timeout:10000})
  if(out.error)throw out.error
  const r=JSON.parse(out.stdout)
  const codes={ok:0,partial:0,no_match:0,invalid_request:2,denied:3,version_mismatch:4,unavailable:5}
  const unversionedLead=request.op==='context'&&request.snapshot===undefined&&r.status==='partial'&&r.snapshot===null
  if(r.v!==1||r.requestId!==request.requestId||r.target!==request.target||codes[r.status]!==out.status||
      (out.status===0&&!unversionedLead&&(!r.snapshot||(request.snapshot&&r.snapshot!==request.snapshot))))throw Error('收到不匹配的响应，停止采用')
  return r
}

// The caller supplies the actual former reader. It is never used as a silent error fallback.
export function select(mode,request,legacy,kb=access){
  if(mode==='legacy')return {source:'legacy',primary:legacy(request)}
  if(mode==='kb')return {source:'kb',primary:kb(request)}
  if(mode!=='shadow')throw Error('指定 legacy、shadow 或 kb')
  const primary=legacy(request)
  let comparison
  try{comparison=kb(request)}catch{comparison={status:'unavailable'}}
  return {source:'legacy',primary,comparison}
}

// Caller-owned example. Reading a referenced item does not resolve an earlier open question.
function handoff(req) {
  const product=access(req)
  const trace=[{stage:'产品设计',requestId:req.requestId,status:product.status,
    objects:product.items.map(x=>x.object),unresolved:product.gaps}]
  const {target,snapshot}=product
  const result={target,snapshot,trace}
  if(!['ok','partial'].includes(product.status)||!snapshot)return result
  const rule=product.items.find(x=>x.object==='rule.open'&&x.via.length>1)
  if(!rule)return result
  // Deliberate counterexample on the same response, not a claim about any legacy filter.
  const directOnly=product.items.filter(x=>x.via.length===1)
  result.filterExample={
    directOnly:directOnly.map(x=>x.object),
    lost:product.items.filter(x=>!directOnly.includes(x)).map(x=>x.object)
  }
  // A decision in this synthetic design task, not an instruction from the reader.
  const pending={object:rule.object,via:rule.via,state:'待确认',
    reason:'手工绑卡是否进入支付开通尚不明确。仅登记时不套用开通规则，涉及开通时需核对授权复用和回执。'}
  trace[0].decision=pending
  // Choose two published references from the related page. No raw source reads.
  for(const [stage,source,id] of [['架构设计','E3','architecture-02'],['方案设计','E5','solution-03']]){
    const ref=rule.evidence.find(e=>e.ref.endsWith('/'+source))?.ref
    if(!ref)break
    const r=access({v:1,op:'evidence',requestId:id,target,snapshot,ref})
    const evidence=r.items.flatMap(item=>item.evidence).find(e=>e.ref===ref)
    const unresolved=[...trace.at(-1).unresolved,...r.gaps]
    if(!evidence)unresolved.push('该阶段未取到原引用，需重新核实。')
    trace.push({stage,requestId:id,status:r.status,snapshot:r.snapshot,ref,decision:trace.at(-1).decision,
      supports:evidence?.supports,unresolved})
    if(!evidence)break
  }
  return result
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const mode=process.argv[2]||'shadow'
  const question=process.argv[3]||'新增手工绑卡'
  const req={v:1,op:'context',requestId:'example-01',target:'sample-k',question}
  if(mode==='handoff'){
    const r=handoff(req)
    console.log(JSON.stringify(r,null,2))
    if(r.trace.length!==3||r.trace.slice(1).some(s=>!s.supports))process.exitCode=5
  }else{
    const legacy=()=>({status:'ok',items:[{content:readFileSync(new URL('../shared/binding.md',import.meta.url),'utf8')}]})
    const reply=select(mode,req,legacy)
    console.log(JSON.stringify(reply,null,2))
    if(!['ok','partial','no_match'].includes(reply.primary.status))process.exitCode=5
  }
}
