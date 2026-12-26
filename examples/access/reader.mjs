// Shared read orchestration example. The trusted installation supplies the provider, never the request.
import {readFileSync} from 'node:fs'

const text = x => typeof x === 'string' && x.trim().length > 0
const exitCodes = {ok:0, partial:0, no_match:0, invalid_request:2, denied:3, version_mismatch:4, unavailable:5}
const failure = new Set(['denied','version_mismatch','unavailable','unsupported'])

function item(row, op, anchors) {
  if (!text(row.object) || !text(row.content) || !Array.isArray(row.evidence)) throw Error('bad item')
  const via = op === 'related' ? row.via : [row.object]
  if (!Array.isArray(via) || !via.every(text) || via.at(-1) !== row.object ||
      (op === 'related' && (via.length < 2 || !anchors.includes(via[0])))) throw Error('bad path')
  const evidence = row.evidence.map(({ref,locator,supports}) => {
    if (![ref,locator,supports].every(text)) throw Error('bad evidence')
    return {ref,locator,supports}
  })
  // Do not forward platform-specific fields, headers or diagnostic metadata.
  return {object:row.object,via,content:row.content,evidence}
}

function exchange(send, request) {
  const r = send(request)
  if (r?.providerV !== 1 || r.requestId !== request.requestId ||
      r.op !== request.op || r.target !== request.target) throw Error('incompatible provider')
  if (failure.has(r.status)) return {status:r.status}
  if (!['ok','partial','no_match'].includes(r.status) ||
      !(text(r.snapshot) || r.snapshot === null) ||
      !Array.isArray(r.items) || !Array.isArray(r.gaps) || !r.gaps.every(text)) throw Error('bad result')
  if (request.snapshot !== null && r.snapshot !== request.snapshot) return {status:'version_mismatch'}
  const items = r.items.map(row=>item(row,request.op,request.objects))
  if ((r.status==='no_match' && (items.length || r.gaps.length)) ||
      (r.status==='ok' && (!items.length || r.gaps.length)) ||
      (r.status==='partial' && !r.gaps.length)) throw Error('inconsistent response')
  if (request.op==='read' && items.some(x=>!x.evidence.some(e=>e.ref===request.ref))) throw Error('wrong reference')
  const gaps = [...r.gaps]
  if (items.some(x=>!x.evidence.length) && !gaps.length) gaps.push('部分内容缺少可复核的引用。')
  return {status:gaps.length?'partial':r.status,items,gaps,snapshot:r.snapshot}
}

export function query(q, send) {
  const requestId = text(q?.requestId) ? q.requestId : null
  const target = text(q?.target) ? q.target : null
  const result = (status,items=[],gaps=[],snapshot=null) => ({v:1,requestId,target,snapshot,status,items,gaps})
  if (!requestId || !target || q.v!==1 || !['context','evidence'].includes(q.op) ||
      (q.snapshot!==undefined && !text(q.snapshot)) ||
      (q.op==='evidence' && (!text(q.ref) || !q.snapshot)) ||
      (q.op==='context' && !text(q.question))) return result('invalid_request')
  const base = {providerV:1,requestId,target,snapshot:q.snapshot??null}
  try {
    const first = exchange(send, q.op==='context' ? {...base,op:'search',question:q.question} :
                                                  {...base,op:'read',ref:q.ref})
    if (failure.has(first.status)) return result(first.status==='unsupported'?'unavailable':first.status)
    const {items,gaps,snapshot} = first
    if (snapshot===null) return result('partial',items,[...gaps,'未核实知识版本，仅供调查，不能据此按版本交接。'])
    if (q.op==='evidence' || !items.length) return result(first.status,items,gaps,snapshot)
    // One batched expansion using the actual search snapshot. Never switch targets on failure.
    const objects = [...new Set(items.map(x=>x.object))]
    const next = exchange(send,{...base,op:'related',snapshot,objects})
    if (next.status==='denied' || next.status==='version_mismatch') return result(next.status)
    if (next.status==='unsupported') gaps.push('来源不支持关联查询，不能排除其他约束。')
    else if (next.status==='unavailable') gaps.push('关联读取失败，不能排除其他约束。')
    else {
      items.push(...next.items)
      gaps.push(...next.gaps)
    }
    return result(gaps.length?'partial':'ok',items,gaps,snapshot)
  } catch {
    return result('unavailable')
  }
}

export function serve(send) {
  let request
  try { request=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,'')) } catch {}
  const response=query(request,send)
  process.stdout.write(JSON.stringify(response)+'\n')
  process.exitCode=exitCodes[response.status]
}
