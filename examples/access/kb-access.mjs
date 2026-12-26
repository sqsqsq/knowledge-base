// JSON from stdin, one reply on stdout. No production commands.
import {main} from './query.mjs'
if(process.argv.length!==2){
  console.error("本例只接受标准输入中的只读请求")
  process.exitCode=2
}else main()
