// Fixture helper only. A real adapter must obtain authorization, locators and snapshots independently.
export function packet(context,records,subject='example',snapshot='s1',scope='training'){
  return {scope,snapshot,subject,context,observations:records.map((data,i)=>({
    status:'available',scope,snapshot,ref:'r'+(i+1),locator:'合成样本 · 第 '+(i+1)+' 条',data
  }))}
}
