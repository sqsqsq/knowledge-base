// Documentation and fixture completeness only. This is not a product or model benchmark.
import {readFileSync,readdirSync,existsSync} from 'node:fs'
import {resolve,dirname,relative,isAbsolute} from 'node:path'
import {fileURLToPath} from 'node:url'
import {strict as assert} from 'node:assert'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const read=p=>readFileSync(resolve(root,p),'utf8')
const markdown=dir=>readdirSync(resolve(root,dir),{recursive:true})
  .filter(x=>x.endsWith('.md')).map(x=>dir+'/'+x.replaceAll('\\','/'))
const docs=['README.md','AGENTS.md',...markdown('docs'),...markdown('examples')]
const cq=read('docs/competency-questions.md')
const ids=[...cq.matchAll(/^\| (CQ-[A-P]\d+|T\d+) \|/gm)].map(m=>m[1])
const required=[...'ABCDEFGHIJKLMNOP'].flatMap(k=>Array.from({length:5},(_,i)=>'CQ-'+k+(i+1))).concat(Array.from({length:10},(_,i)=>'T'+(i+1)))
assert.deepEqual([...ids].sort(),[...required].sort(),'missing or duplicate capability IDs')
const shared=markdown('examples/shared').map(read).join('\n')
const evidence=[...shared.matchAll(/^\| (E\d+) \| (portal|service|notes) · (\S+) (\d+)–(\d+) 行/gm)]
assert.equal(evidence.length,6)
for(const [,id,source,file,a,b] of evidence){
  const lines=read('examples/enrollment/inputs/'+source+'/'+file).trimEnd().split(/\r?\n/)
  assert(+a<=+b && +a>0 && +b<=lines.length,'invalid reference '+id)
}
const arch=read('docs/architecture.md')
for(const header of ['1 逻辑视图','2 进程视图','3 开发视图','4 物理视图','5 场景视图'])assert(arch.includes('## '+header),header)
const checks=read('docs/acceptance.md')
const cases=[...checks.matchAll(/^\| (A\d+) \| (S\d+(?:、S\d+)*) \|/gm)]
assert.deepEqual(cases.map(m=>m[1]),Array.from({length:25},(_,i)=>'A'+String(i+1).padStart(2,'0')))
const scenes=[...arch.matchAll(/^\| (S\d+) /gm)].map(m=>m[1])
assert.equal(scenes.length,15)
assert.deepEqual(new Set(cases.flatMap(m=>m[2].split('、'))),new Set(scenes))
for(const m of checks.matchAll(/\b(CQ-[A-Z]\d+|T\d+)\b/g))assert(ids.includes(m[1]),m[1])
let links=0,examples=0
for(const path of docs){
 const txt=read(path)
 assert(!/[\t ]+$/m.test(txt),'trailing whitespace: '+path)
 assert(!/[\uFFFD¤]|[A-Z]:[\\/]|\/Users\/|TODO\b|TBD\b/.test(txt),'local path or draft placeholder: '+path)
 assert.equal((txt.match(/^```/gm)||[]).length%2,0,'open fence: '+path)
 for(const m of txt.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)){JSON.parse(m[1]);examples++}
 for(const [,link] of txt.matchAll(/\]\(([^)\n]+)\)/g)){
   if(link.startsWith('https://'))continue
   const [p,anchor]=link.split('#')
   const dest=p?resolve(root,dirname(path),decodeURIComponent(p)):resolve(root,path)
   const rel=relative(root,dest)
   assert(!isAbsolute(rel)&&!/^(\.\.|reports|temp)([\\/]|$)/i.test(rel)&&existsSync(dest),path+' → '+link)
   if (path.startsWith('examples/shared/')) assert(rel.replaceAll('\\','/').startsWith('examples/shared/'),'standalone example must stay local')
   if(anchor){
     const headings=[...read(rel).matchAll(/^#+ (.+)$/gm)].map(m=>m[1].trim().replaceAll(' ','-').toLowerCase())
     assert(headings.includes(decodeURIComponent(anchor)),path+' # '+link)
   }
   links++
 }
 let columns
 for(const line of txt.split(/\r?\n/)){
   if(!line.startsWith('|')){columns=undefined;continue}
   columns??=line.split('|').length
   assert.equal(line.split('|').length,columns,path+' '+line)
 }
}
assert(examples>=3)
console.log('PASS: '+docs.length+' docs, '+links+' local links, '+examples+' JSON examples, '+ids.length+' questions, 4+1 views, '+scenes.length+' scenarios and '+cases.length+' acceptance cases.')
