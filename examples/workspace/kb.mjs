// Interaction prototype only. It never opens a source repository, sends data or invokes a model.
import {existsSync, lstatSync, readFileSync, realpathSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';

const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
const [verb='status',...args]=process.argv.slice(2);
const sha=text=>createHash('sha256').update(text).digest('hex');
const version='demo-1';
function check(p){ if(existsSync(p)&&lstatSync(p).isSymbolicLink()) throw Error('演示目录不能使用链接'); }
const load=(name)=>{const file=join(root,name);check(file);return readFileSync(file,'utf8')};
function run(){
  const config=JSON.parse(load('kb.workspace.json'));
  if(config.fixture!=='equipment-lab-v1')throw Error('只支持内置虚构示例');
  const stateDir=join(root,'.kb');
  const dbPath=join(stateDir,'demo.sqlite');
  check(stateDir);check(dbPath);
  const source=load('sample.md');
  const fp=sha(source);
  const mutating=verb==='build'||verb==='submit';
  if(!['status','resume','ask','build','submit','doctor'].includes(verb))throw Error("未知操作，支持 status、ask、build、resume、submit、doctor");
  const base={workspace:config.name,root,version,mode:"本地演示，无外部连接"};
  if(verb==='doctor')return {...base,locationOK:true,source:"sample.md",hasLocalState:existsSync(dbPath)};
  if(verb==='ask'){
    return {...base,question:args.join(' ')||'改成自助领用，哪些要求仍然保留？',evidence:source,hint:'这里只返回固定示例原文。请由当前 Agent 分析，引用依据并区分未知。'};
  }
  if(!existsSync(dbPath)&&verb!=='build'){
    if(verb==='submit')throw Error('此工作区未创建任务');
    return {...base,status:'尚未创建',hint:'用 build 启动合成任务，不会连接外部资源。'};
  }
  if(mutating)mkdirSync(stateDir,{recursive:true});
  const db=new DatabaseSync(dbPath,{readOnly:!mutating});
  try{
    db.exec('PRAGMA busy_timeout=3000');
    if(mutating)db.exec('BEGIN IMMEDIATE');
    if(verb==='build')db.exec("CREATE TABLE IF NOT EXISTS job(slot INTEGER PRIMARY KEY,id TEXT, fingerprint TEXT, draft TEXT)");
    let row=db.prepare('SELECT * FROM job WHERE slot=1').get();
    if(!row && verb==='build'){
      db.prepare('INSERT INTO job VALUES(1,?,?,NULL)').run(randomUUID(),fp);
      row=db.prepare('SELECT * FROM job WHERE slot=1').get();
    }
    if(!row)throw Error('演示任务缺失');
    if(row.fingerprint!==fp)throw Error('样例版本已改变，须使用原内容恢复或另建工作区');
    if(verb==='submit'){
      const [id,label]=args;
      if(id!==row.id)throw Error('目标工作区与任务不匹配');
      if(!['shared','local','unknown'].includes(label)||args.length!==2)throw Error('只接受演示选项 shared / local / unknown');
      if(row.draft && row.draft!==label)throw Error('另一会话已提交不同草稿，保留原记录');
      if(!row.draft)db.prepare('UPDATE job SET draft=? WHERE slot=1').run(label);
      row.draft=label;
    }
    if(mutating)db.exec('COMMIT');
    const available=verb==='resume'||verb==='build';
    return {...base,job:row.id,status:row.draft?'草稿已记录，未批准':'等待当前 Agent 分析',draft:row.draft,
      ...(available?{evidence:source,question:'人员资格检查是所有方式共享、仅窗口专属，还是未知？请给出依据。'}:{})};
  }finally{db.close()}
}
if(verb==='judge'){
  const {guide,plan,goals,events}=await import('./rules/plan.mjs')
  try{
    let result
    if(!args.length)result={goals:Object.keys(goals),events:Object.keys(events)}
    else if(args[0]==='structure'&&args.length===1){
      const {classify,probe}=await import('./model.mjs')
      const {fromDraft,diagnose}=await import('./rules/modeling.mjs')
      const cases=JSON.parse(load('kit/observations.json'))
      const {versions}=probe(cases.probe)
      const test={
        id:'CQ-D1',reference:versions.map(x=>x.expected),extracted:versions.map(x=>x.observed),
        encodings:{
          link:{meaning:versions.map(x=>JSON.stringify(x.reads))},
          rule:{meaning:versions.map(x=>JSON.stringify(x.exits)),replay:versions.map(x=>x.scoped)}
        }
      }
      result={placement:fromDraft(classify(cases.more)),contrast:diagnose(test)}
    }
    else if(args[0]==='demo'&&args.length===1){
      const {demo,brief}=await import('./examples/judgment/demo.mjs')
      const {query}=await import('./query.mjs')
      result=brief(demo(query))
    }else if(args[0]==='plan'&&args.length>=2){
      const {requirements}=await import('./rules/modeling.mjs')
      const questions=plan({goals:[args[1]],events:args.slice(2)})
      result={questions,requirements:requirements(questions.map(row=>row.id))}
    }else if(args.length===1)result=guide(args[0])
    else throw Error('Unknown arguments')
    console.log(JSON.stringify(result,null,2))
  }catch(e){console.error(e.message);process.exitCode=2}
}else if(verb==='model'){
  const {main}=await import('./model.mjs')
  try{main(args)}catch(e){console.error(e instanceof SyntaxError?'请检查 JSON 格式。':e.message);process.exitCode=2}
}else if(verb==='ask'&&args.join(' ')==='--request-file - --json'){
  const {main}=await import('./query.mjs')
  main()
}else{
  try{console.log(JSON.stringify(run(),null,2))}catch(e){console.error(e.message);process.exitCode=1}
}
