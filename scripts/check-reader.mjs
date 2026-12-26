// Platform behavior contract. These synthetic replies contain no operational credentials.
import assert from 'node:assert/strict'
import {query} from '../examples/access/reader.mjs'

const q={v:1,requestId:'suite',target:'example',op:'context',question:'an example'}
const page={object:'topic',content:'text',evidence:[{ref:'R',locator:'section',supports:'statement'}]}
const hit={...page,object:'condition',via:['topic','condition']}
function send(req,extra={}){
  const {providerV,op,target,requestId}=req
  return {providerV,op,target,requestId,snapshot:'s1',status:'ok',gaps:[],
          items:[op==='related'?hit:page],...extra}
}
const calls=[]
const accepted=query({...q,command:'ignored',user:'ignored',endpoint:'ignored'},req=>{
  calls.push(req)
  return send(req,{optionalFutureField:1,items:[{...(req.op==='related'?hit:page),privateField:'never pass'}]})
})
const common={providerV:1,target:q.target,requestId:q.requestId}
assert.deepEqual(calls,[
  {...common,op:'search',snapshot:null,question:q.question},
  {...common,op:'related',snapshot:'s1',objects:['topic']}
])
assert.equal(accepted.status,'ok')
assert.deepEqual(accepted.items,[{...page,via:['topic']},hit])
assert.equal(accepted.optionalFutureField,undefined)

function check(expected,fn,request=q){
  const result=query(request,fn)
  assert.equal(result.status,expected)
  if(['unavailable','denied','version_mismatch','invalid_request'].includes(expected)){
    assert.deepEqual(result.items,[])
    assert.equal(result.snapshot,null)
  }
  return result
}
for(const bad of [{providerV:2},{target:'other'},{requestId:'other'},{op:'other'},{status:'new_state'}]){
  check('unavailable',r=>send(r,bad))
}
const later=extra=>r=>send(r,r.op==='related'?extra:{})
for(const status of ['unsupported','unavailable']){
  const partial=check('partial',later({status}))
  assert.equal(partial.items.length,1)
  assert.ok(partial.gaps.length)
}
check('unavailable',later({items:[{...hit,via:['other','condition']}]}))
check('denied',later({status:'denied'}))
check('version_mismatch',later({snapshot:'s2'}))
check('version_mismatch',r=>send(r),{...q,snapshot:'s2'})
check('version_mismatch',r=>send(r,{snapshot:null}),{...q,snapshot:'s1'})
check('ok',later({status:'no_match',items:[]}))
const incomplete=check('partial',later({items:[{...hit,evidence:[]}]}))
assert.ok(incomplete.gaps.length)
check('unavailable',()=>{throw Error('private diagnostic')})
let attempts=0
const degraded=check('partial',r=>{attempts++;return send(r,{snapshot:null})})
assert.equal(degraded.snapshot,null)
assert.equal(attempts,1)
const read={...q,op:'evidence',snapshot:'s1',ref:'R'}
check('unavailable',r=>send(r,{status:'unsupported'}),read)
check('unavailable',r=>send(r),{...read,ref:'wrong'})
check('ok',r=>send(r),read)
check('invalid_request',()=>{throw Error('must not be called')},{...q,op:'publish'})
console.log('PASS: provider v1 routing, optional fields, partial reads, unversioned hits, denials, stale versions and invalid replies.')
