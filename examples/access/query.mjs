// Fixture only. Uses the published sample, never workspace state or arbitrary user paths.
import {readFileSync} from 'node:fs'
import {query as collect,serve} from './reader.mjs'

const version = 'sample-1'
const pages = [
  {object:'capability.bind', file:'binding.md', aliases:['绑卡','银行卡登记','银行卡绑定','绑定银行卡'], refs:['E1','E2']},
  {object:'rule.open', file:'opening.md', aliases:['支付开通','开通支付','授权复用','支付授权','发起授权'], refs:['E3','E4','E5','E6']}
]
const load = name => readFileSync(new URL('../shared/'+name, import.meta.url),'utf8').replaceAll('\r\n','\n')
const path = ['capability.bind','scenario.open','rule.open']
const invert = page => page === pages[0] ? path : [...path].reverse()
const ref = id => version+'/evidence/'+id

function sampleProvider(q) {
  const {requestId,target,op}=q
  const result = (status,items=[],gaps=[]) =>
    ({providerV:1,requestId,target,op,snapshot:version,status,items,gaps})
  if(q.providerV!==1)return result('unsupported')
  if(q.target!=='sample-k') return result('denied')
  if(q.snapshot!==null && q.snapshot!==version) return result('version_mismatch')
  try{
    const evidence=load('evidence.md').split('\n')
    function read(page,route) {
      const refs=page.refs.map(id=>{
        const row=evidence.find(line=>line.startsWith('| '+id+' |'))
        if(!row)throw Error('missing reference')
        return {ref:ref(id),locator:row.split('|')[2].trim(),supports:row.split('|')[3].trim()}
      })
      return {object:page.object,via:route,content:load(page.file),evidence:refs}
    }
    if(op==='read'){
      const page=pages.find(p=>p.refs.some(id=>ref(id)===q.ref))
      return page?result('ok',[read(page,[page.object])]):result('no_match')
    }
    if(op==='search'){
      const page=pages.find(p=>p.aliases.some(a=>q.question.includes(a))||q.question===p.object)
      return page?result('ok',[read(page,[page.object])]):result('no_match')
    }
    if(op!=='related')return result('unsupported')
    const anchor=pages.find(p=>q.objects.includes(p.object))
    if(!anchor)return result('no_match')
    const peer=read(pages.find(p=>p!==anchor),invert(anchor))
    return result('partial',[peer],['手工录入的适用场景未证实。','策略内部的地域条件未获得，提案不能作正式规则。'])
  }catch{return result('unavailable')}
}

export const query = request => collect(request,sampleProvider)
export const main = () => serve(sampleProvider)
