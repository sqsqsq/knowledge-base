// One vocabulary for requirements, placement and review. These are record shapes, not enterprise classes.
import {describe} from './index.mjs'
import {dict,requireData,scalar,text,unique} from './shared.mjs'

export const forms={
  object:{label:'对象',anchor:'范围内的稳定身份',keep:'身份对应、职责边界、生命周期',avoid:'名称或单次访问不决定业务身份'},
  field:{label:'属性',anchor:'所属对象与字段',keep:'值、单位、缺失语义及引用用途',avoid:'不能用同名字段自动创建对象'},
  link:{label:'关系',anchor:'起点、谓词、终点和适用范围',keep:'方向、限定、参与组与证据',avoid:'反查不新增事实，路径可达不等于必经'},
  claim:{label:'陈述',anchor:'主语、主张与限定',keep:'层次、极性、范围、时点和来源',avoid:'静态观察不能直接成为制度或运行结果'},
  rule:{label:'条件规则',anchor:'控制的业务结果和场景',keep:'前提组合、顺序、退出、例外和效果',avoid:'不得把一个条件组合拆成多个独立充分条件'},
  evidence:{label:'证据',anchor:'登记来源、版本与定位',keep:'允许披露的依据和派生关系',avoid:'同源转述不能增加独立依据数量'},
  decision:{label:'决定',anchor:'有权决定记录与具体事项',keep:'所依据的版本、责任、范围、期限、替代关系',avoid:'模型意见和采纳记录分开'},
  task:{label:'任务记录',anchor:'任务、作用域和输入版本',keep:'当前个案、假设、处置、未决和交接',avoid:'不据此改写现行基线'}
}

export function requirements(ids){
  const selected=new Map()
  for(const id of unique(ids)){
    const card=describe(id)
    for(const form of unique([...card.forms,'evidence'])){
      requireData(Object.hasOwn(forms,form))
      if(!selected.has(form))selected.set(form,{form,...forms[form],neededBy:[]})
      selected.get(form).neededBy.push(id)
    }
  }
  return [...selected.values()]
}

// A verified mechanical slot stays a draft. This bridge never promotes a technical identity by itself.
const carriers=new Map([['BusinessObject','object'],['Property','field'],['reads','link'],
  ['references','link'],['BusinessRule','rule']])
export function fromDraft(draft){
  requireData(draft.status==='structural_draft'&&text(draft.snapshot)&&dict(draft.locations))
  return draft.slots.map(slot=>{
    const shape=carriers.get(slot.carrier)
    const trace=slot.evidence.map(ref=>draft.locations[ref])
    const anchored=trace.length>0 && trace.every(p=>p&&text(p.origin)&&Number.isInteger(p.line)&&p.line>0&&text(p.excerpt))
    const destination=anchored&&shape?'candidate':'retain_evidence'
    return {slot:slot.slot,form:destination==='candidate'?shape:'evidence',destination,
      snapshot:draft.snapshot,evidence:slot.evidence,rule:slot.rule}
  })
}

// Gate a representation proposal using two independent, opposite answers to the same question.
// The host supplies test observations, not model verdicts. "loss" is limited to the declared encodings.
export function diagnose({id,reference,extracted,encodings,consumed=undefined}){
  const allowed=describe(id).forms.filter(x=>x!=='task'&&x!=='evidence')
  if(!allowed.length)return {action:'check_workflow'}
  const pair=values=>Array.isArray(values)&&values.length===2&&values.every(scalar)
  const agrees=values=>pair(values)&&values.every((x,i)=>x===reference[i])
  if(!pair(reference)||reference[0]===reference[1])return {action:'need_contrast'}
  if(!agrees(extracted))return {action:'check_extraction'}
  const tested=allowed.filter(k=>dict(encodings)&&Object.hasOwn(encodings,k)&&pair(encodings[k]?.meaning))
  const distinct=tested.filter(k=>encodings[k].meaning[0]!==encodings[k].meaning[1])
  const fits=distinct.filter(k=>agrees(encodings[k].replay))
  if(fits.length){
    if(consumed!==undefined&&!agrees(consumed))return {action:'check_downstream',fits}
    return {action:'reuse_existing',fits}
  }
  const missing=allowed.filter(k=>!tested.includes(k))
  if(missing.length)return {action:'try_remaining',missing}
  if(distinct.length)return {action:'check_interpretation'}
  return {action:'review_representation',tested,scope:'tested_encodings_only'}
}
