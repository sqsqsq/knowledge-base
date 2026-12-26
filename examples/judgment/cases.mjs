// Deliberately separate from the runtime catalogue. Two synthetic, discriminating inputs per ID.
// Expectations concern the narrow mechanical decision only.
export const pairs={}
function put(id,change,first,second){
  const key=id.startsWith('T')?id:'CQ-'+id
  if(Object.hasOwn(pairs,key))throw Error(key)
  pairs[key]={change,first,second}
}
const pick=(context,rows,signal,detail={})=>({context,rows,signal,detail})
const day='2026-06-01', at={at:day}
const edge=(from,rel,to)=>({from,rel,to})
const walk=(start,rows,signal='witnessed_paths')=>pick({start},rows,signal)
const blocked='no_path_observed'
const clause=(id,when,effect)=>({id,when,effect})
const apply=(values,rows,signal,detail={})=>pick({...at,values},rows,signal,detail)
const staged=(expected,values,signal,detail={})=>pick({expected},Object.entries(values).map(([stage,value])=>({stage,value})),signal,detail)
const before=(id,value)=>({side:'before',id,value}), after=(id,value)=>({side:'after',id,value})
const dims=(id,note,a,b,signal='dimensions_differ')=>{
  const one={id:'left',...a}
  put(id,note,pick({},[one,{...a,id:'right'}],'aligned_dimensions'),pick({},[one,{...a,...b,id:'right'}],signal))
}
const covered=(item,inventory='独立登记')=>({kind:'expect',item,inventory})
const found=item=>({kind:'found',item})
const excluded=(item,reason)=>({kind:'exclude',item,reason})
const decision=(kind,subject,version,unit,from='2026-01-01')=>({id:'d1',kind,subject,version,unit,from})
const source=(id,event)=>({id,event,parents:[]})
const derived=(id,...parents)=>({id,parents})
const linked=(input,dependent)=>({input,dependent})
const tested=(id,test,expected,version='v1')=>({kind:'expect',id,test,version,expected})
const run=(item,test,actual,version='v1')=>({kind:'run',case:item,test,actual,version})
const trial=(id,before,after,resultBefore,resultAfter)=>({id,before,after,resultBefore,resultAfter})
const change=(factor,original,next,constant='fixed')=>[{[factor]:original,other:constant},{[factor]:next,other:constant}]
const A={space:'sales',key:'14',label:'预约'}
put('A1','名字不变，只换登记键',
  pick({},[A,{...A}],'same_source_key'),pick({},[A,{...A,key:'15'}],'separate_keys'))
const meanings=[{id:'m1',term:'工单',domain:'维修',value:'检修记录'},{id:'m2',term:'工单',domain:'售后',value:'客户请求'}]
put('A2','撤去工作领域限定',
  pick({term:'工单',domain:'维修'},meanings,'one_meaning'),pick({term:'工单'},meanings,'alternatives'))
const service={id:'entry',goal:'预约',status:'已提供',value:'现场取号'}
put('A3','同一服务仅剩拟建记录',
  pick({goal:'预约',status:'已提供'},[service],'one_meaning'),
  pick({goal:'预约',status:'已提供'},[{...service,status:'计划'}],'not_found'))
const alias={id:'a',term:'原始单',context:'入库',value:'等价'}
put('A4','另出现同语境的历史上位词解释',
  pick({term:'原始单',context:'入库'},[alias],'one_meaning'),
  pick({term:'原始单',context:'入库'},[alias,{...alias,id:'b',value:'上位'}],'alternatives'))
put('A5','拆分边存在，但反向不能认作旧身份的新去向',
  walk('原部',[edge('原部','successor','甲部'),edge('原部','successor','乙部')]),
  walk('原部',[edge('甲部','successor','原部')],blocked))

const uses=[edge('登记','uses','绑定'),edge('开通','uses','绑定')]
const opening=[...uses,edge('授权条件','constrains','开通')]
put('B1','把使用关系换成目录归属',walk('绑定',uses),walk('绑定',[edge('登记','belongs','绑定')],blocked))
const risk=[clause('A',{risk:'high'},'复核')]
put('B2','风险等级未知时不得判定可选步骤必须执行',apply({risk:'high'},risk,'applicable'),apply({},risk,'conditions_missing'))
const split=[clause('separate',{role:'requester'},'禁止兼任')]
put('B3','换成未规定的角色',apply({role:'requester'},split,'determined',{effect:'禁止兼任'}),apply({role:'auditor'},split,'uncovered'))
put('B4','删除接手方的签收观察',
  staged('单9',{produced:'单9',transferred:'单9',accepted:'单9'},'observed_end_to_end'),
  staged('单9',{produced:'单9',transferred:'单9'},'unobserved_stage',{stage:'accepted'}))
const local=[{...clause('region',{area:'北',role:'员工'},'本地制度'),from:'2026-01-01',until:'2026-06-01'}]
put('B5','只改变业务时点到失效当日',
  pick({at:'2026-05-31',values:{area:'北',role:'员工'}},local,'applicable'),apply({area:'北',role:'员工'},local,'excluded'))

const order=[before('实物','库内'),after('单据','已建')]
put('C1','新增领取单不等于物品已交付',
  pick({},[...order,after('实物','交付')],'changed',{changed:['实物']}),
  pick({},[...order,after('实物','库内')],'changed',{changed:[],retained:['实物']}))
put('C2','消费行为只有日志提及',
  walk('发货',[edge('发货','writes','出库状态'),edge('回访','reads','出库状态')]),
  walk('发货',[edge('发货','writes','出库状态'),edge('回访','mentions','出库状态')],blocked))
const retire=[clause('reject',{state:'已结清',event:'取消'},'禁止')]
put('C3','改变起始状态后原禁止条款不再覆盖',
  apply({state:'已结清',event:'取消'},retire,'determined',{effect:'禁止'}),
  apply({state:'待结清',event:'取消'},retire,'uncovered'))
const cancel=[clause('archive',{agreement:'expired'},'归档'),clause('pay',{debt:'settled'},'终止欠款义务')]
put('C4','合同到期时仍未核到结清状态',
  apply({agreement:'expired',debt:'outstanding'},cancel,'applicable',{excluded:[{id:'pay',because:['debt']}]}),
  apply({agreement:'expired'},cancel,'conditions_missing'))
const sequence={id:'s',from:'申请',to:'归档',value:'先后'}
put('C5','同一对动作同时有先后和替代两种描述',
  pick({from:'申请',to:'归档'},[sequence],'one_meaning'),
  pick({from:'申请',to:'归档'},[sequence,{...sequence,id:'s2',value:'替代'}],'alternatives'))

put('D1','把规则方向倒过来，绑定起点不变',walk('绑定',opening),walk('绑定',[...uses,edge('开通','constrains','授权条件')],blocked))
const delivery=[clause('all',{},'退货核验'),clause('pickup',{mode:'上门'},'取件码')]
put('D2','只明确直营网点免用，不能据此排除自行寄回',
  apply({mode:'自寄'},delivery,'applicable',{excluded:[{id:'pickup',because:['mode']}]}),
  apply({mode:'自寄'},[delivery[0],clause('pickup',{isBranch:false},'取件码')],'conditions_missing'))
const table=[clause('lo',{band:'低',valid:true},'自动'),clause('hi',{band:'高',valid:true},'复核')]
put('D3','固定有效状态，只改金额区间',
  apply({band:'低',valid:true},table,'determined',{effect:'自动'}),apply({band:'高',valid:true},table,'determined',{effect:'复核'}))
const competing=[clause('ordinary',{},'复核'),clause('except',{type:'员工'},'免复核')]
const override={over:'except',under:'ordinary',authority:'决议1',when:{type:'员工'}}
put('D4','撤去明确的优先依据',
  apply({type:'员工'},[...competing,override],'determined',{effect:'免复核'}),
  apply({type:'员工'},competing,'incompatible_effects'))
const reuse=[{...clause('voucher',{actor:'林',item:'凭据1',purpose:'开通'},'可沿用'),from:'2026-01-01'}]
put('D5','使用主体和凭据相同，改变用途',
  apply({actor:'林',item:'凭据1',purpose:'开通'},reuse,'applicable'),apply({actor:'林',item:'凭据1',purpose:'扣款'},reuse,'excluded'))

const citation={claim:'r1',edition:'4',form:'table_row',excerpt:'若高风险则复核'}
put('E1','内容为标题时不算完整条款',
  pick({claim:'r1',edition:'4'},[citation],'located'),
  pick({claim:'r1',edition:'4'},[{...citation,form:'title'}],'no_verified_excerpt'))
const times=[{id:'new',kind:'approved',recorded:'2026-05-01',from:'2026-07-01'},
  {id:'event',kind:'observation',recorded:'2026-05-12',observed:'2026-04-30'}]
put('E2','同一发布日期，在生效前后查询',pick(at,times,'no_effective_rule',{future:['new'],observations:['event']}),
  pick({at:'2026-07-01'},times,'effective',{active:['new']}))
const limits=[{...clause('n',{region:'北'},'准许'),subject:'报销',from:'2026-03-01'},
              {...clause('s',{region:'南'},'禁止'),subject:'报销',from:'2026-03-01'}]
put('E3','只把禁止范围改为同一区域',
  pick({},limits,'no_collision_in_sample'),pick({},[limits[0],{...limits[1],when:{region:'北'}}],'overlap'))
const sites=[covered('站点1'),covered('站点2'),found('站点1')]
put('E4','移除对第二站点的明确排除',
  pick({},[...sites,excluded('站点2','已停用依据')],'listed_scope_covered'),pick({},sites,'coverage_gap',{absent:['站点2']}))
const adoption={...at,subject:'交付标准',version:'2',unit:'甲'}
put('E5','只剩参考材料，没有采纳决定',
  pick(adoption,[decision('adopt','交付标准','2','甲')],'adoption_recorded'),
  pick(adoption,[decision('reference','交付标准','2','甲')],'reference_only'))

dims('F1','原否决前提已经消失',{constraint:'无实时接口',environment:'本地',cost:'低'},{constraint:'有实时接口'})
dims('F2','缺少历史案例的成因',{trigger:'队列阻塞',cause:'配额',environment:'峰期'},{cause:null},'incomplete_dimensions')
const updates=[linked('制度','结论'),linked('结论','摘要'),linked('入职制度','新人指南')]
put('F3','改变的是另一份材料',pick({changed:['制度']},updates,'recheck',{unreached:['新人指南']}),
  pick({changed:['节假日']},updates,'no_known_dependent'))
const aRetired=[before('题1','允许'),before('题2','不适用'),after('题1','允许')]
put('F4','相同问题集有一道不再可答',
  pick({},[...aRetired,after('题2','不适用')],'no_difference'),pick({},aRetired,'changed',{removed:['题2']}))
const low={issue:'错别字',decision:'发布',link:'affects'}
const top={issue:'对象混淆',decision:'合并',link:'blocks'}
put('F5','重复记录不增加名额权重。改变另一项被阻断的决策',
  pick({limit:1},[low,low,top],'ranked',{chosen:[{issue:'对象混淆',count:1,blocked:1,decisions:['合并']}]}),
  pick({limit:1},[low,low,top,{...low,decision:'对外通知',link:'blocks'},{...low,decision:'归档',link:'blocks'}],
       'ranked',{chosen:[{issue:'错别字',count:3,blocked:2,decisions:['发布','对外通知','归档']}]}))

put('G1','只有标题提及规则',walk('签收',[edge('人工窗口','implements','签收')]),
  walk('签收',[edge('人工窗口','mentions','签收')],blocked))
dims('G2','同一需求在不同环境效果有差异',{condition:'有效',effect:'开通',environment:'生产'},{effect:'等待'})
dims('G3','人民币金额换了最小单位',{type:'整数',unit:'元',grain:'订单',nulls:'空',precision:0},{unit:'分'})
const testA=tested('超额','test-limit','拒绝')
put('G4','只有旧版本成功记录',
  pick({},[testA,run('超额','test-limit','拒绝')],'verified_cases'),pick({},[testA,run('超额','test-limit','拒绝','v0')],'unverified_cases',{otherVersion:['超额']}))
dims('G5','能力只部署在试点区域',{goal:'预约',condition:'实名',contract:'v1',quality:'常规',deployment:'全国'},{deployment:'试点'})

put('H1','消费者仍用旧版字段',
  walk('region@2',[edge('报表','uses','region@2'),edge('考核','uses','报表')]),
  walk('region@2',[edge('报表','uses','region@1')],blocked))
const toggle=[clause('switch',{env:'prod',enabled:true},'新路由')]
put('H2','只有默认配置，缺生产实值',
  apply({env:'prod'},[...toggle,{kind:'runtime_value',env:'prod',enabled:true,observed:day}],'determined',{effect:'新路由'}),
  apply({env:'prod',enabled:true},toggle,'conditions_missing'))
const retry=[clause('retry',{timedOut:true,committed:false},'可重试')]
put('H3','超时但已经写入与未核实写入',apply({timedOut:true,committed:true},retry,'excluded'),
  apply({timedOut:true},retry,'conditions_missing'))
const perf={target:'在线查询',metric:'p95',unit:'ms',window:'高峰'}
const goal={...perf,kind:'goal',comparator:'<=',value:200}
put('H4','将同窗分位数改为平均值',
  pick({},[goal,{...perf,kind:'measure',value:200}],'within_target'),
  pick({},[goal,{...perf,kind:'measure',value:170,metric:'avg'}],'no_comparable_measurement'))
const regression=[linked('字段变更','消费逻辑'),linked('消费逻辑','边界测试'),linked('无关入口','未变用例')]
put('H5','改变技术入口，重评不同的测试集合',
  pick({changed:['字段变更']},regression,'recheck',{unreached:['未变用例']}),
  pick({changed:['无关入口']},regression,'recheck',{unreached:['消费逻辑','边界测试']}))

put('I1','只有组织隶属，缺少交接',
  walk('受理',[edge('受理','handsTo','线下复核'),edge('线下复核','handsTo','交付')]),
  walk('受理',[edge('受理','reportsTo','主管')],blocked))
dims('I2','相同目标服务不同受众',{audience:'个人',goal:'排期',rules:'v1',data:'共用',service:'普通'},{audience:'企业'})
dims('I3','有独立资源隔离要求',{outcome:'预订成功',precondition:'实名',audience:'员工',isolation:'共享'},{isolation:'专属'})
put('I4','候选供应商尚未成为实际依赖',
  walk('底层供应商',[edge('短信','dependsOn','底层供应商'),edge('回访','dependsOn','底层供应商')]),
  walk('底层供应商',[edge('短信','proposed','底层供应商')],blocked))
put('I5','独立清单出现了没有记录的目标',
  pick({},[covered('登记'),found('登记')],'listed_scope_covered'),
  pick({},[covered('登记'),found('登记'),covered('复核')],'coverage_gap',{absent:['复核']}))

const switchPair=change('check','on','off')
put('J1','删除结果应当不变的库存限制对照',
  pick({factor:'check'},[trial('授权',...switchPair,'禁止','允许'),trial('无库存',...switchPair,'禁止','禁止')],'contrast_observed'),
  pick({factor:'check'},[trial('授权',...switchPair,'禁止','允许')],'need_contrast'))
const rulesForNew=[clause('general',{},'审查'),clause('local',{channel:'线下'},'到店确认')]
put('J2','没有确定新类别属于哪种渠道',
  apply({channel:'线上'},rulesForNew,'applicable',{excluded:[{id:'local',because:['channel']}]}),
  apply({},rulesForNew,'conditions_missing'))
dims('J3','同编号分属不同身份空间',{identity:'甲/123',grain:'客户',states:'可用',approver:'所有者'},{identity:'乙/123'})
const past=[clause('inProgress',{state:'已批',period:'切换前'},'可补件')]
put('J4','旧申请在切换前尚未批准',
  apply({state:'已批',period:'切换前'},past,'applicable'),apply({state:'待批',period:'切换前'},past,'excluded'))
const costs=change('cost',2,4)
put('J5','两个情境中的选择不再翻转',
  pick({factor:'cost'},[trial('城区',...costs,'甲','乙'),trial('郊区',...costs,'甲','甲')],'contrast_observed'),
  pick({factor:'cost'},[trial('城区',...costs,'甲','甲'),trial('郊区',...costs,'甲','甲')],'need_contrast'))

const hypotheses=[clause('limit',{quotaHit:true},'限流'),clause('address',{invalidAddress:true},'地址不合规')]
put('K1','同一症状缺少地址核查',apply({quotaHit:false,invalidAddress:true},hypotheses,'applicable'),
  apply({quotaHit:false},hypotheses,'conditions_missing'))
const expand=change('size',1,2)
const control=trial('离线',...expand,'不变','不变')
put('K2','扩容时同时取消限流',
  pick({factor:'size'},[trial('在线',...expand,'延时','正常'),control],'contrast_observed'),
  pick({factor:'size'},[trial('在线',expand[0],{size:2,other:'取消限流'},'延时','正常'),control],'confounded'))
const failedTrial=[clause('failed',{site:'异地',connection:'慢'},'曾失败')]
put('K3','改变负例的必要条件',
  apply({site:'异地',connection:'慢'},failedTrial,'applicable'),apply({site:'异地',connection:'快'},failedTrial,'excluded'))
dims('K4','原技术限制消失',{technology:'不兼容',cost:'低',organization:'未授权'},{technology:'已兼容'})
const copies=[source('原文','事故1'),derived('简报','原文'),derived('转载','简报')]
put('K5','将转载改为独立事件',
  pick({citations:['简报','转载']},copies,'one_origin',{events:['事故1']}),
  pick({citations:['简报','转载']},[...copies.slice(0,2),source('转载','事故2')],'multiple_origins'))

const fixes=[covered('首次维修','工单'),covered('返修','工单'),found('首次维修')]
put('L1','移除独立工单清单',
  pick({},fixes,'coverage_gap',{absent:['返修']}),pick({},[found('首次维修')],'inventory_missing'))
const points=[{band:'低',valid:true},{band:'高',valid:true}]
put('L2','删除高档的决策行',
  pick({points},table,'listed_points_covered'),pick({points},table.slice(0,1),'matrix_hole'))
const localConflict=[{...limits[0],until:'2026-04-01'},{...limits[1],when:{region:'北'},from:'2026-04-01'}]
put('L3','第二条提前一天生效，形成一天的重叠',
  pick({},localConflict,'no_collision_in_sample'),
  pick({},[localConflict[0],{...localConflict[1],from:'2026-03-31'}],'overlap'))
const linkOK={approved:'E2',delivered:'E2',found:'E2',expanded:'E2',cited:'E2'}
put('L4','命中后展开只剩下旧例外',
  staged('E2',linkOK,'observed_end_to_end'),staged('E2',{...linkOK,expanded:'E1'},'first_difference',{stage:'expanded'}))
put('L5','实际执行一项没有对应条文的限制',
  pick({},[covered('发放'),found('发放')],'listed_scope_covered'),
  pick({},[covered('发放'),found('发放'),found('补押金')],'coverage_gap',{extra:['补押金']}))

dims('M1','同一名称改用包裹为计数单位',
  {numerator:'按时完成',denominator:'应交付',grain:'订单',unit:'%',window:'月',zone:'东八',exclusions:'退货'},{grain:'包裹'})
const baseline={source:'100',joins:'100',definition:'订单',refresh:'10时',result:'95%'}
put('M2','关联使一单重复，两份报表末值也不同',
  staged(baseline,baseline,'observed_end_to_end'),staged(baseline,{...baseline,joins:'101',result:'94%'},'first_difference',{stage:'joins'}))
put('M3','同名字段缺少经证实的转换',
  walk('发货时间',[edge('发货时间','feeds','履约汇总'),edge('履约汇总','feeds','及时率')]),
  walk('发货时间',[edge('发货时间','namesake','汇总时间')],blocked))
dims('M4','当前存在延迟补录',{definition:'按时',source:'台账',grain:'单',completion:'完整',refresh:'日'},{completion:'待补录'})
const metric={metric:'按时率',unit:'订单',cutoff:'2026-05-31'}
const records=[{...metric,item:'a',bucket:'count'},{...metric,item:'b',bucket:'miss'},{...metric,item:'a',bucket:'count'}]
put('M5','只有上月的授权快照',
  pick(metric,records,'computed_sample',{ratio:0.5,numerator:1,denominator:2}),
  pick({...metric,cutoff:'2026-06-30'},records,'no_current_data'))

put('N1','只采纳了不同的外部版本',
  pick(adoption,[decision('adopt','交付标准','2','甲')],'adoption_recorded'),
  pick(adoption,[decision('adopt','交付标准','1','甲')],'reference_only'))
const use={...at,actor:'张',item:'说明书',action:'发送',purpose:'服务',audience:'客户'}
const allow={kind:'allow',id:'许可',actor:'张',item:'说明书',action:'发送',purpose:'服务',audience:'客户',from:'2026-01-01'}
const delegation={kind:'role',actor:'张',role:'代理',from:'2026-01-01',until:'2026-06-01'}
const byRole={...allow,role:'代理'}
put('N2','委托到达失效日',
  pick({...use,at:'2026-05-31'},[byRole,delegation],'within_recorded_scope'),pick(use,[byRole,delegation],'no_authority_evidence'))
const internal={...allow,action:'读取',purpose:'调查',audience:'内部'}
put('N3','从内部读取变为对外发送',
  pick({...use,action:'读取',purpose:'调查',audience:'内部'},[internal],'within_recorded_scope'),pick(use,[internal],'no_authority_evidence'))
put('N4','一次授权已用完',pick(use,[{...allow,limit:1,used:0}],'within_recorded_scope'),
  pick(use,[{...allow,limit:1,used:1}],'no_authority_evidence'))
const checkStep=tested('签收复核','动作记录','已核实')
put('N5','没有同一期间的执行记录',pick({},[checkStep,run('签收复核','动作记录','已核实')],'verified_cases'),
  pick({},[checkStep],'unverified_cases',{untested:['签收复核']}))

put('O1','仅能证实已填写，缺完成凭据',
  pick({},[covered('登记'),covered('签收'),found('登记'),found('签收')],'listed_scope_covered'),
  pick({},[covered('登记'),covered('签收'),found('登记')],'coverage_gap',{absent:['签收']}))
const operations=[clause('post',{status:'已核',role:'经办'},'提交')]
put('O2','岗位相同，个案状态未取得',
  apply({case:'A9',role:'经办'},[...operations,{kind:'case_state',case:'A9',status:'已核',observed:day}],'determined',{effect:'提交'}),
  apply({case:'A9',role:'经办'},operations,'conditions_missing'))
const wait=[clause('expected',{withinWindow:true,ack:false},'继续等待')]
put('O3','没有可核实的等待窗口',
  apply({withinWindow:true,ack:false},wait,'applicable'),apply({ack:false},wait,'conditions_missing'))
const backup={...at,subject:'离线预案',version:'v1',unit:'网点'}
put('O4','正式预案只有过期版本',
  pick(backup,[decision('adopt','离线预案','v1','网点')],'adoption_recorded'),
  pick(backup,[{...decision('adopt','离线预案','v1','网点'),until:'2026-01-15'}],'reference_only'))
const confirmed={id:'x',kind:'承诺',audience:'客户',value:'次日'}
put('O5','对客承诺换成内部估计',
  pick({kind:'承诺',audience:'客户'},[confirmed],'one_meaning'),
  pick({kind:'承诺',audience:'客户'},[{...confirmed,kind:'估计',audience:'内部'}],'not_found'))

const basePolicy=[{sequence:1,clause:'a',version:'1',action:'base',value:'签收'},{sequence:1,clause:'b',version:'1',action:'base',value:'两份'}]
const correction={sequence:2,clause:'b',action:'replace',replaces:'1',version:'2',value:'一份'}
put('P1','补丁引用了错误基线',
  pick(at,[...basePolicy,correction],'rebuilt',{current:{a:{version:'1',value:'签收'},b:{version:'2',value:'一份'}}}),
  pick(at,[...basePolicy,{...correction,replaces:'0'}],'baseline_mismatch'))
put('P2','转载指向未收录的原件',pick({citations:['原文','简报','转载']},copies,'one_origin'),
  pick({citations:['简报','转载']},copies.slice(1),'origin_unknown'))
dims('P3','观察发现实际流程多一项',{action:'验收',scope:'新设备',period:'六月'},{action:'验收后重测'})
put('P4','一条新要求尚在试验，未正式采纳',pick(adoption,[decision('adopt','交付标准','2','甲')],'adoption_recorded'),
  pick(adoption,[decision('draft','交付标准','2','甲')],'reference_only'))
const fixed={accepted:'v2',rendered:'v2',indexed:'v2',retrieved:'v2',reused:'v2'}
put('P5','已换正文但活跃工单仍用旧稿',
  staged('v2',fixed,'observed_end_to_end'),staged('v2',{...fixed,reused:'v1'},'first_difference',{stage:'reused'}))

put('T1','保持起点，去掉反查的使用关系',walk('绑定',opening),walk('绑定',[opening[2]],blocked))
const scopeLinks=[linked('扫描','扫描校验'),linked('支付开通','授权'),linked('授权','回执检查')]
put('T2','改范围时只重开实际依赖项',
  pick({changed:['扫描']},scopeLinks,'recheck',{unreached:['授权','回执检查']}),
  pick({changed:['支付开通']},scopeLinks,'recheck',{unreached:['扫描校验']}))
const dispute={kind:'required',id:'地域复用',basis:'证据3',version:'r1',owner:'产品',disposition:'pending'}
const next={...dispute,kind:'received',reason:'待确认审批范围'}
put('T3','换会话时将未决擅自改成已采用',
  pick({},[dispute,next],'handoff_preserved'),pick({},[dispute,{...next,disposition:'use'}],'handoff_gap',{invalid:['地域复用']}))
const needed={kind:'required',id:'核验',basis:'制度3',version:'r3'}
put('T4','重要项在产物中失去处置',
  pick({},[needed,{...needed,kind:'received',reason:'共享条件',disposition:'use'}],'handoff_preserved'),
  pick({},[needed],'handoff_gap',{missingItems:['核验']}))
put('T5','同一主张一份正文不可核',
  pick({claim:'r1'},[citation],'located'),pick({claim:'r1'},[citation,{...citation,form:'preview'}],'some_excerpts'))
dims('T6','用户假设与当前能力范围相反',{presence:'不存在',scope:'总部'},{presence:'已有'})
put('T7','同一复盘之外出现独立负例',
  pick({citations:['简报','转载']},copies,'one_origin'),
  pick({citations:['简报','转载','失败记录']},[...copies,source('失败记录','事件2')],'multiple_origins'))
const plans=[{id:'要求',plan:'base',value:'纸质'},{id:'要求',plan:'A',value:'电子'},{id:'要求',plan:'B',value:'并行'}]
put('T8','一个隔离方案无法取回',
  pick({sequence:['A','B','base']},plans,'isolated_views',{baseline:{要求:'纸质'}}),
  pick({sequence:['A','B','base']},plans.slice(0,2),'unknown_plan'))
put('T9','增加同范围显式禁止',pick(use,[allow],'within_recorded_scope'),
  pick(use,[allow,{...allow,kind:'deny',id:'限制'}],'restricted'))
const deliverySteps={reported:'更正2',accepted:'更正2',published:'更正2',reread:'更正2',disposed:'更正2'}
put('T10','下游尚未验读',
  staged('更正2',deliverySteps,'observed_end_to_end'),
  staged('更正2',{...deliverySteps,reread:null},'unobserved_stage',{stage:'reread'}))
