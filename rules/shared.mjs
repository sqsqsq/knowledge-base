// Pure operations on normalized, already authorized observations. No IO or model calls.
export const known = value => value !== null && value !== undefined && value !== ''
export const scalar = value => known(value) && ['string','boolean','number'].includes(typeof value) &&
  (typeof value!=='number' || Number.isFinite(value))
export const text = value => typeof value==='string' && !!value.trim()
export const dict = value => value!==null && typeof value==='object' && !Array.isArray(value)
export const unique = values => [...new Set(values)]
export const field = (row,k) => Object.hasOwn(row,k) ? row[k] : undefined
export const list = x => Array.isArray(x) ? x : [x]
export const out = (signal,detail={},state='observed') => ({state,signal,detail})
export const missing = (signal='missing_input',detail={}) => out(signal,detail,'unknown')
export const conflict = (signal,detail={}) => out(signal,detail,'conflict')
export const partial = (signal,detail={}) => out(signal,detail,'partial')
export function requireData(test){
  if(!test) throw new TypeError('Input is outside the supported evidence contract')
}
export function keyed(rows,key='id'){
  requireData(rows.every(r=>text(r[key])) && unique(rows.map(r=>r[key])).length===rows.length)
  return new Map(rows.map(r=>[r[key],r]))
}
export function day(value){
  requireData(text(value)&&/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value))&&
    new Date(value).toISOString().slice(0,10)===value)
  return value
}
// Synthetic fixtures use dates and left-closed, right-open intervals.
// Omitted end is open, null is explicitly unknown. A missing date cannot prove applicability.
export function interval(row){
  if(!text(row.from)||row.until===null)return null
  const start=day(row.from)
  const end=row.until===undefined?'~':day(row.until)
  requireData(start<end)
  return [start,end]
}
export function active(row,at){
  const window=interval(row)
  if(!window||!text(at))return null
  return window[0]<=day(at) && at<window[1]
}
export const compareScalar = (a,b) => scalar(a)&&scalar(b) ? a===b : null
export function matchFields(condition,values){
  requireData(dict(condition)&&dict(values))
  const missingKeys=[],different=[]
  for(const [k,options] of Object.entries(condition)){
    const candidates=list(options)
    requireData(candidates.length && candidates.every(scalar))
    const value=field(values,k)
    if(!scalar(value))missingKeys.push(k)
    else if(!candidates.includes(value))different.push(k)
  }
  return {missingKeys,different}
}
