// Private-page service worker. Generated into the share output by scripts/share.mjs.
// Every file of the app is published as AES-256-GCM ciphertext. Once the unlock page has
// derived the key, this worker answers every same-scope request with the decrypted file,
// so the app runs unmodified. The key is a non-extractable CryptoKey kept in IndexedDB.
const BUILD='9424dd20ce63'
const CHUNK=4194304
const SCOPE=self.registration.scope
const SCOPE_PATH=new URL(SCOPE).pathname
const DB='private-page',STORE='k'

self.addEventListener('install',()=>self.skipWaiting())
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))

let memoryKey=null,indexPromise=null
function db(){
 return new Promise((resolve,reject)=>{
  const r=indexedDB.open(DB,1)
  r.onupgradeneeded=()=>r.result.createObjectStore(STORE)
  r.onsuccess=()=>resolve(r.result)
  r.onerror=()=>reject(r.error)
 })
}
async function idb(mode,fn){
 const d=await db()
 try{
  return await new Promise((resolve,reject)=>{
   const tx=d.transaction(STORE,mode),req=fn(tx.objectStore(STORE))
   tx.oncomplete=()=>resolve(req&&req.result)
   tx.onerror=tx.onabort=()=>reject(tx.error)
  })
 }finally{d.close()}
}
async function getKey(){
 if(memoryKey)return memoryKey
 try{memoryKey=(await idb('readonly',s=>s.get('key')))||null}catch{memoryKey=null}
 return memoryKey
}
async function clearKey(){
 memoryKey=null;indexPromise=null
 try{await idb('readwrite',s=>s.delete('key'))}catch{}
}
self.addEventListener('message',e=>{
 if(e.data&&e.data.type==='key'&&e.data.key){memoryKey=e.data.key;indexPromise=null}
 if(e.data&&e.data.type==='forget'){clearKey()}
})

const enc=new TextEncoder()
const aad=(id,i,last)=>enc.encode(id+':'+i+':'+(last?1:0))
const b64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0))

async function part(name){
 const r=await fetch(SCOPE+name)
 if(!r.ok)throw Error('Missing part')
 return new Uint8Array(await r.arrayBuffer())
}
/** Yields each decrypted chunk of a file, reading its parts one at a time. */
async function* chunks(key,f){
 let p=0,buf=null,off=0
 for(let i=0;i<f.chunks;i++){
  if(!buf||off>=buf.byteLength){buf=await part(f.parts[p++]);off=0}
  const n=Math.min(CHUNK,f.size-i*CHUNK),len=12+n+16
  const iv=buf.subarray(off,off+12),ct=buf.subarray(off+12,off+len)
  off+=len
  yield new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(f.id,i,i===f.chunks-1)},key,ct))
 }
}
async function whole(key,f){
 const out=new Uint8Array(f.size);let o=0
 for await(const c of chunks(key,f)){out.set(c,o);o+=c.byteLength}
 return out
}
async function loadIndex(key){
 const meta=await (await fetch(SCOPE+'meta.json',{cache:'no-cache'})).json()
 const data=await whole(key,meta.index)
 return JSON.parse(new TextDecoder().decode(data))
}

const LOCK='<a href="./?forget" id="private-forget" style="position:fixed;left:50%;top:8px;transform:translateX(-50%);z-index:2147483647;font:11px/1 system-ui,sans-serif;color:rgba(0,0,0,.45);background:rgba(255,255,255,.55);padding:4px 6px;border-radius:4px;text-decoration:none">Forget this device</a>'

async function serve(req,rel){
 const key=await getKey()
 if(!key)return fetch(req)
 if(req.mode==='navigate'||!indexPromise)indexPromise=loadIndex(key)
 let index
 try{index=await indexPromise}
 catch(err){
  indexPromise=null
  // A key that no longer opens the index (new password or redeploy) is dropped; the unlock page returns.
  if(err&&err.name==='OperationError')await clearKey()
  return fetch(req)
 }
 const f=index.files[rel]
 if(!f)return req.mode==='navigate'?fetch(req):new Response('Not found',{status:404})
 const headers={'Content-Type':f.type,'Content-Length':String(f.size),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
 if(req.method==='HEAD')return new Response(null,{headers})
 if(rel==='index.html'){
  const html=new TextDecoder().decode(await whole(key,f)).replace('</body>',LOCK+'</body>')
  delete headers['Content-Length']
  return new Response(html,{headers})
 }
 const it=chunks(key,f)
 const body=new ReadableStream({
  async pull(c){
   try{const {value,done}=await it.next();done?c.close():c.enqueue(value)}
   catch(e){c.error(e)}
  }
 })
 return new Response(body,{headers})
}

self.addEventListener('fetch',e=>{
 const req=e.request,url=new URL(req.url)
 if(url.origin!==location.origin||!url.pathname.startsWith(SCOPE_PATH))return
 if(req.method!=='GET'&&req.method!=='HEAD')return
 let rel=decodeURIComponent(url.pathname.slice(SCOPE_PATH.length))
 // The worker, the public meta file and the ciphertext parts always come from the network.
 if(rel==='sw.js'||rel==='meta.json'||/^[0-9a-f]{16,}\.bin$/.test(rel))return
 if(req.mode==='navigate'&&url.searchParams.has('forget')){
  e.respondWith(clearKey().then(()=>fetch(SCOPE+'index.html?forget',{cache:'no-cache'})))
  return
 }
 if(rel===''||rel.endsWith('/'))rel+='index.html'
 e.respondWith(serve(req,rel))
})
