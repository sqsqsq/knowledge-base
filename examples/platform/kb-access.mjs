// This small launcher belongs to the *installing* side. upstream/ is the untouched ZIP.
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {serve} from './upstream/kit/reader.mjs'

const home = fileURLToPath(new URL('.',import.meta.url))
const provider = fileURLToPath(new URL('connector.py',import.meta.url))
// Local exercise uses Python on PATH. An enterprise installation pins its own executable.
const python = process.platform==='win32' ? 'python.exe' : 'python3'
if(process.argv.length!==2) process.exit(2)
serve(message=>{
  const child=spawnSync(python,['-I','-B',provider],{
    cwd:home, input:JSON.stringify(message), encoding:'utf8', shell:false, timeout:4000, windowsHide:true
  })
  if(child.error || child.status!==0) throw Error('provider failed')
  return JSON.parse(child.stdout)
})
