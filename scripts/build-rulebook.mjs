// Offline reviewer. The browser never runs project inputs. It displays real precomputed outcomes.
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {strict as assert} from 'node:assert'
import {describe,evaluate,ids,next,operations} from '../rules/index.mjs'
import {forms} from '../rules/modeling.mjs'
import {pairs} from '../examples/judgment/cases.mjs'
import {packet} from '../examples/judgment/input.mjs'

const read=p=>readFileSync(new URL(p,import.meta.url),'utf8')
const md=read('../docs/competency-questions.md')
const groups=Object.fromEntries([...md.matchAll(/^## ([A-P])\s+(.+)$/gm)].map(m=>[m[1],m[2].trim()]))
groups.T='任务执行与交接'
const original=Object.fromEntries([...md.matchAll(/^\| (CQ-[A-P]\d+|T\d+) \| (.+?) \| (.+?) \|/gm)].map(m=>[m[1],{question:m[2],criterion:m[3]}]))
assert.deepEqual(ids,Object.keys(original))
assert.deepEqual(ids,Object.keys(pairs))
const rows=ids.map(id=>{
  const card=describe(id)
  const {change,first,second}=pairs[id]
  function test(example,restriction=''){
    const input=packet(example.context,example.rows)
    if(restriction)input.observations=[{status:restriction}]
    const result=evaluate(id,input)
    if(!restriction){
      assert.equal(result.signal,example.signal,id)
      for(const [key,value] of Object.entries(example.detail))assert.deepEqual(result.detail[key],value,id)
    }
    // Show the same observation with and without a real downstream dependency.
    const {question,scope,snapshot,subject}=result
    const dependency={question,scope,snapshot,subject,decision:'示例交付'}
    const action=card.review.trigger==='mandate'
    const task={intent:action?'request_authorization':'deliver',
      dependencies:[{...dependency,outcomes:card.review.trigger==='clarify'?['后果甲','后果乙']:[]}]}
    const routing=[
      ['仅调查',next(result)],
      ['有交付依赖，还有获准来源可查',next(result,{...task,sources:['补查@2']})],
      [action?'正式申请授权，已查完可用材料':card.review.trigger==='clarify'?'交付后果不同，已查完可用材料':'有交付依赖，已查完可用材料',next(result,task)]
    ]
    return {input:restriction?{status:restriction}:{context:example.context,records:example.rows},
      result,follow:routing[0][1],routing}
  }
  return {id,group:id.replace(/^CQ-/,'')[0],...original[id],...card,change,
    runs:[test(first),test(second),test(first,'unchecked'),test(first,'denied')]}
})
const tasks=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('./check-workflows.mjs',import.meta.url)),'--json'],
  {encoding:'utf8',timeout:60000,windowsHide:true}))
const data=JSON.stringify({groups,forms,rows,tasks,operations}).replaceAll('<','\\u003c')
const html=read('./rulebook.html').replace('<!--local-judgment-records-->',()=>data)
const dist=new URL('../dist/',import.meta.url)
mkdirSync(dist,{recursive:true})
const output=new URL('KB-90题判定手册.html',dist)
writeFileSync(output,html)
console.log('Built:',fileURLToPath(output),rows.length,'decisions,',tasks.length,'scenarios,',Buffer.byteLength(html),'bytes')
