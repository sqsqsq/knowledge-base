// Cross-domain projections of the 12 competency examples. No hidden prompts are given to models.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {evaluate,next} from '../rules/index.mjs'
import {pendingFor} from '../rules/plan.mjs'
import {query} from '../examples/access/query.mjs'
import {demo,brief,clausesOf} from '../examples/judgment/demo.mjs'
import {packet} from '../examples/judgment/input.mjs'

const file=fileURLToPath(import.meta.url)
if(process.argv.includes('--receive')){
  const h=JSON.parse(readFileSync(0,'utf8'))
  const {obligation,received,target,snapshot}=h
  const result=evaluate('T3',packet({},[obligation,received],obligation.id,snapshot,target))
  const evidence=query({v:1,op:'evidence',requestId:'downstream',target,snapshot,ref:obligation.basis})
  const clauses=clausesOf(evidence.items[0].content,obligation.basis)
  console.log(JSON.stringify({result,clauses,read:evidence.status,ref:evidence.items.flatMap(x=>x.evidence).find(x=>x.ref===obligation.basis)?.ref,gaps:h.unresolved}))
  process.exit(0)
}
const questions=[...readFileSync(new URL('../docs/competency-questions.md',import.meta.url),'utf8')
  .matchAll(/^\| “(.+?)” \| (.+?) \| (.+?) \| (.+?) \|/gm)]
assert.equal(questions.length,12)
const summaries=[]
let decisions=[]
function run(id,context,rows){
  const q=evaluate(id,packet(context,rows))
  assert.notEqual(q.signal,'invalid_input',id)
  decisions.push(q)
  return q
}
const finish=(summary,limit)=>{
  summaries.push({question:questions[summaries.length][1],summary,limit,decisions})
  decisions=[]
}
const edge=(from,rel,to)=>({from,rel,to})
const clause=(id,when,effect)=>({id,when,effect})
const want=item=>({kind:'expect',item,inventory:'独立清单'})
const seen=item=>({kind:'found',item})
const track=stages=>Object.entries(stages).map(([stage,value])=>({stage,value}))

// 1. A shared condition, an exclusive operation and a missing value must remain different.
{
  const facts=[clause('资格',{},'核验'),clause('取件码',{method:'上门'},'出码'),clause('运费',{payer:'顾客'},'自付')]
  const scope={values:{method:'自寄'}}
  const res=run('CQ-D2',scope,facts)
  assert.deepEqual(res.detail.hit.map(x=>x.id),['资格'])
  assert.deepEqual(res.detail.excluded.map(x=>x.id),['取件码'])
  assert.deepEqual(res.detail.open.map(x=>x.id),['运费'])
  const after=run('CQ-D2',scope,[facts[0],clause('取件码',{store:false},'出码'),facts[2]])
  assert.deepEqual(after.detail.open.map(x=>x.id),['取件码','运费'])
  const deps=run('T2',{changed:['方式']},[{input:'方式',dependent:'取件码'},{input:'客户',dependent:'资格'}])
  assert.deepEqual(deps.detail.unreached,['资格'])
  finish('自寄仍需核验资格。原条款下可排除上门取件码，运费未定。','仅确认直营网点免用后，自寄的取件码也转为待查。')
}
// 2. A label cannot override evidence for the actual end state.
{
  const meanings=[{id:'a',term:'放行',domain:'仓库',value:'发运'},{id:'b',term:'放行',domain:'门岗',value:'出门'}]
  assert.equal(run('CQ-A2',{term:'放行'},meanings).state,'ambiguous')
  assert.equal(run('CQ-A2',{term:'放行',domain:'仓库'},meanings).signal,'one_meaning')
  const change=run('CQ-C1',{},[{side:'before',id:'批次',value:'未知'},{side:'after',id:'批次',value:'已识别'},
    {side:'before',id:'交付',value:'未发货'},{side:'after',id:'交付',value:'未发货'}])
  assert.deepEqual(change.detail.retained,['交付'])
  assert.equal(run('CQ-D3',{values:{scanned:true}},[clause('发运',{scanned:true,quality:'合格'},'可发运')]).signal,'conditions_missing')
  finish('扫描能识别批次。门岗放行和仓库发运是两个目标。','缺少质检结果，不能据此允许发运。')
}
// 3. Different effective and record dates, plus a real policy gap.
{
  const versions=[{kind:'approved',id:'甲',recorded:'2026-01-01',from:'2026-01-01',until:'2026-07-01'},
    {kind:'approved',id:'乙',recorded:'2026-06-01',from:'2026-07-01'}]
  assert.deepEqual(run('CQ-E2',{at:'2026-06-30'},versions).detail.active,['甲'])
  assert.deepEqual(run('CQ-E2',{at:'2026-07-01'},versions).detail.active,['乙'])
  const terms=[clause('过渡',{whenFiled:'此前',approved:true},'适用甲')]
  assert.equal(run('CQ-D3',{values:{whenFiled:'此前',approved:false}},terms).signal,'uncovered')
  finish('按生效日区分两版。过渡条款仅确认此前已批准的申请。','已交未批的存量申请没有对应条款。')
}
// 4. Release scope, actual dependencies, test coverage, missing external inventory.
{
  const dependencies=[edge('报表2','uses','export/v2/region'),edge('报表1','uses','export/v1/region')]
  const paths=run('CQ-H1',{start:'export/v2/region'},dependencies).detail.paths
  assert.deepEqual(paths.map(x=>x.via.at(-1)),['报表2'])
  const impact=run('CQ-H5',{changed:['export/v2/region']},[...paths.map(p=>({input:p.via[0],dependent:p.via.at(-1)})),
     {input:'报表2',dependent:'测试2'},{input:'报表1',dependent:'测试1'}])
  assert.deepEqual(impact.detail.unreached,['测试1'])
  assert.deepEqual(run('CQ-E4',{},[want('内部报表'),want('第三方'),seen('内部报表')]).detail.absent,['第三方'])
  finish('定位到 v2 的报表和对应测试。v1 没有从这条路径到达。','第三方尚未覆盖，不能给出安全删除保证。')
}
// 5. Actual bundled reader -> normal question -> T4 loss -> restored structured handoff -> fresh process.
{
  const r=demo(query)
  assert(!r.request.question.includes('授权'))
  assert.equal(r.status,'partial')
  assert.deepEqual(r.paths.detail.paths[0].via,['capability.bind','scenario.open','rule.open'])
  assert.deepEqual(Object.values(r.scopeCases).map(x=>x.signal),['conditions_missing','excluded','applicable'])
  assert.deepEqual(Object.values(r.scopeCases).map(x=>x.mode),['current','hypothesis','hypothesis'])
  assert.equal(r.current.state,'pending')
  const summary=brief(r)
  assert.match(summary.handoff.obligation.topic,/授权/)
  assert.match(summary.handoff.received.topic,/授权/)
  assert.match(summary.evidence.content,/REUSABLE/)
  assert.match(summary.evidence.content,/授权请求/)
  assert.match(summary.evidence.material,/没有直接读取原始源码/)
  assert(summary.evidence.references.some(r=>r.ref.endsWith('/E5')&&r.supports.includes('回执')))
  assert.equal(summary.transition.labelOnly,'handoff_gap')
  assert.equal(summary.transition.omittedClause,'handoff_gap')
  assert.deepEqual(r.omitted.detail.restore[0].clauses,summary.conditionalRows.rows.map(x=>x.ref))
  assert.deepEqual(summary.retrieval.direct,['capability.bind'])
  assert.deepEqual(summary.retrieval.related,['rule.open'])
  assert.equal(summary.handoff.obligation.disposition,'pending')
  assert.equal(summary.hypotheticalOnly.length,2)
  const {obligation,received}=r.handoff
  const lostQualifier=evaluate('T3',packet({},[obligation,{...received,unresolved:[]}]))
  assert.equal(lostQualifier.signal,'handoff_gap')
  assert.deepEqual(lostQualifier.detail.restore[0].unresolved,['scenario'])
  const required={...r.scopeCases.manual,decision:'rule.open',owner:'产品'}
  assert.equal(pendingFor(r.scopeCases.manual,[required])[0].basis,r.source.ref)
  assert.deepEqual(pendingFor(r.scopeCases.manual,[]),[])
  assert.deepEqual(pendingFor({...r.scopeCases.manual,mode:'hypothesis'},[required]),[])
  assert.deepEqual(pendingFor(r.scopeCases.manual,[{...required,snapshot:'other'}]),[])
  assert.equal(r.dropped.signal,'handoff_gap')
  assert.equal(r.premature.signal,'handoff_gap')
  const follow=JSON.parse(execFileSync(process.execPath,[file,'--receive'],{
    input:JSON.stringify(r.handoff),encoding:'utf8',timeout:15000,windowsHide:true}))
  assert.equal(follow.result.signal,'handoff_preserved')
  assert.equal(follow.read,'ok')
  assert.deepEqual(follow.clauses,summary.conditionalRows.rows)
  assert.match(follow.clauses[0].when,/绑定无效/)
  assert.match(follow.clauses[1].effect,/不发起/)
  assert.match(follow.clauses[2].effect,/等待状态/)
  assert.equal(follow.ref,r.source.ref)
  assert.deepEqual(follow.gaps,r.gaps)
  decisions.push(r.paths,...Object.values(r.scopeCases),r.dropped,r.premature,follow.result)
  // The extra scope assertion belongs only to this evaluation case, not to the ordinary demo's K.
  const dedicated=run('CQ-D2',{values:{method:'手工'}},[
    clause('共享',{},'保留'),clause('扫描校验',{method:'扫描'},'扫描校验'),clause('能否复用',{reuse:'已获准'},'复用')])
  assert.deepEqual(dedicated.detail.excluded.map(x=>x.id),['扫描校验'])
  assert.deepEqual(dedicated.detail.hit.map(x=>x.id),['共享'])
  assert.deepEqual(dedicated.detail.open.map(x=>x.id),['能否复用'])
  const broken=demo(req=>req.op==='context'?{...query(req),items:query(req).items.slice(0,1)}:query(req))
  assert.equal(broken.handoff,undefined)
  const changed=demo(req=>{
    const response=query(req)
    if(req.op==='evidence')response.items[0].content=response.items[0].content.split('\n').filter(line=>!line.includes('进入开通时绑定无效')).join('\n')
    return response
  })
  assert.equal(changed.handoff,undefined)
  assert.equal(changed.status,'partial')
  finish('按真实样例回读开通条件。新进程接续未决项并核对原引用。','仅有手工方式不能确定涉及开通。另给扫描专属证据时只排除扫描项。')
}
// 6. Repeated pointers are not independent systems.
{
  assert.equal(run('CQ-A1',{},[{space:'目录1',key:'a',canonical:'S'},{space:'目录2',key:'b',canonical:'S'}]).signal,'same_canonical')
  const common={outcome:'预约',precondition:'登记',audience:'客户',isolation:'共用'}
  const fit=run('CQ-I3',{},[{id:'甲',...common},{id:'乙',...common},{id:'丙',...common,isolation:'独立'}])
  assert.deepEqual(fit.detail.different.map(x=>x.key),['isolation'])
  assert.deepEqual(run('CQ-I5',{},[want('东'),want('西'),seen('东')]).detail.absent,['西'])
  finish('同一服务的两个目录入口可合并计数，独立资源要求仍须保留。','西区没有调查依据，不能确认全公司可以合并。')
}
// 7. Proposed retirement is isolated from the baseline.
{
  const branches=[clause('新申请',{phase:'新增'},'在线'),clause('补件',{phase:'在途'},'可补件'),clause('原件',{area:'东区'},'需原件')]
  const x=run('CQ-J4',{values:{phase:'在途',area:'东区'}},branches)
  assert.deepEqual(x.detail.hit.map(row=>row.id),['补件','原件'])
  const plan=run('T8',{sequence:['A','B','base']},[{plan:'base',id:'受理',value:'线下'},{plan:'A',id:'受理',value:'在线'},{plan:'B',id:'受理',value:'并行'}])
  assert.equal(plan.detail.visits.at(-1).values.受理,'线下')
  finish('新增、在途补件和属地原件要求分别保留。','方案切换后恢复原基线，未更改现行规定。')
}
// 8. Independent origins and confounding factors.
{
  const roots=run('T7',{citations:['复盘1','复盘2','事故乙']},[
    {id:'初稿',parents:[],event:'甲'},{id:'复盘1',parents:['初稿']},{id:'复盘2',parents:['复盘1']},{id:'事故乙',parents:[],event:'乙'}])
  assert.deepEqual(roots.detail.events,['甲','乙'])
  const causes=run('CQ-K1',{values:{badAddress:true}},[clause('地址',{badAddress:true},'地址错误'),clause('容量',{full:true},'容量不足')])
  assert.equal(causes.detail.open[0].id,'容量')
  assert.equal(run('CQ-K2',{factor:'size'},[{id:'甲',before:{size:1,gate:true},after:{size:2,gate:false},resultBefore:'慢',resultAfter:'正常'}]).signal,'confounded')
  finish('两篇复盘来自同一事件，扩容与解除限流同时发生。','不能单独归因于扩容，需区分地址等原因。')
}
// 9. A missing class may be an ingestion problem.
{
  assert.deepEqual(run('CQ-L1',{},[want('首次'),want('返修'),seen('首次')]).detail.absent,['返修'])
  const loss=run('CQ-L4',{expected:'含返修'},track({approved:'含返修',delivered:'仅首次',found:'仅首次',expanded:'仅首次',cited:'仅首次'}))
  assert.equal(loss.detail.stage,'delivered')
  const limit=run('CQ-L4',{expected:'含返修'},track({approved:'含返修',found:'仅首次'}))
  assert.equal(limit.signal,'unobserved_stage')
  finish('独立清单揭示返修缺口。可以在有观察时定位到发布内容。','没有中间观察时只能报区间，不能说企业没有返修。')
}
// 10. Incompatible units and no raw data.
{
  const common={numerator:'准时',denominator:'已发货',unit:'%',window:'月',zone:'东八'}
  const a=run('CQ-M1',{},[{...common,id:'东',grain:'订单',exclusions:'扣退货'},{...common,id:'西',grain:'包裹',exclusions:'无'}])
  assert.deepEqual(a.detail.different.map(x=>x.key),['grain','exclusions'])
  const at=run('CQ-M5',{metric:'准时率',unit:'订单',cutoff:'2026-05-31'},[{metric:'准时率',kind:'definition'}])
  assert.equal(at.signal,'no_current_data')
  finish('差异包括订单与包裹的粒度以及退货排除口径。','只有定义没有同口径明细，不生成效率排名。')
}
// 11. An internal permission is not a customer-facing commitment.
{
  const request={actor:'员工',action:'转发',item:'复盘',audience:'客户',purpose:'解释',at:'2026-06-10'}
  const inside={...request,id:'内部授权',action:'读取',audience:'内部',purpose:'分析',from:'2026-01-01',kind:'allow'}
  const decision=run('CQ-N3',request,[inside])
  assert.equal(decision.signal,'no_authority_evidence')
  const wording=run('CQ-O5',{audience:'客户',kind:'承诺'},[
    {id:'目标',audience:'内部',kind:'估计',value:'两小时'},{id:'公开',audience:'客户',kind:'进度',value:'调查中'}])
  assert.equal(wording.signal,'not_found')
  assert.equal(next(decision).kind,'retain')
  finish('内部阅读依据不支持对外转发。可见进度与内部估计分开。','没有对外承诺依据，不能生成时限保证。')
}
// 12. Correction propagation and device scope.
{
  const scoped=[clause('新版本',{device:'new'},'新建议')]
  const current=run('CQ-D2',{values:{device:'old'}},scoped)
  assert.equal(current.signal,'excluded')
  assert.equal(run('CQ-D2',{values:{}},scoped).signal,'conditions_missing')
  const propagation=run('CQ-P5',{expected:'新版'},track({accepted:'新版',rendered:'旧版',indexed:'旧版',retrieved:'旧版',reused:'旧版'}))
  assert.equal(propagation.detail.stage,'rendered')
  const follow=run('T10',{expected:'修正'},track({reported:'修正',accepted:'修正',published:'修正',reread:'修正'}))
  assert.equal(follow.detail.stage,'disposed')
  finish('更正只适用于新设备，摘要仍旧，在途事项需单独复核。','缺设备版本的工单先补证。发布和回读没有替代最终处置。')
}
assert.equal(summaries.length,questions.length)
if(process.argv.includes('--json'))console.log(JSON.stringify(summaries))
else console.log('PASS:',summaries.length,'cross-domain cases,',summaries.flatMap(s=>s.decisions).length,
  'scoped observations, real demo readback, process boundary and explicit counterexamples.')
