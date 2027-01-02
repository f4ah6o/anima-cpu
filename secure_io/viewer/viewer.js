"use strict";
const limit = 32*1024*1024
function requireValid(ok){if(!ok)throw Error("invalid")}
function decode(buffer){
  const view=new DataView(buffer), data=new Uint8Array(buffer), utf=new TextDecoder("utf8",{fatal:true,ignoreBOM:true})
  let pos=0,count=0
  function read(depth=0){
    requireValid(depth<=8 && ++count<=4096)
    const head=view.getUint8(pos++),major=head>>5,ai=head&31
    if(major===7){
      if(ai===27){
        const f=view.getFloat64(pos);pos+=8;requireValid(Number.isFinite(f));return f
      }
      requireValid(ai>=20&&ai<=22)
      return [false,true,null][ai-20]
    }
    requireValid(major<=5 && ai<=27)
    let n=ai
    if(ai>=24){
      n=ai===24?view.getUint8(pos):ai===25?view.getUint16(pos):ai===26?view.getUint32(pos):view.getBigUint64(pos)
      pos+=1<<(ai-24)
    }
    if(major<2)return typeof n==="bigint"?(major?-1n-n:n):(major?-1-n:n)
    if(ai>=24)requireValid(n>=[24,256,65536,4294967296][ai-24]);n=Number(n)
    if(major<=3){
      requireValid(pos+n<=buffer.byteLength && (major===2||n<=65536))
      const s=data.subarray(pos,pos+=n)
      return major===2?s:utf.decode(s)
    }
    requireValid(n<=64)
    if(major===4)return Array.from({length:n},()=>read(depth+1))
    const obj=Object.create(null)
    for(let i=0;i<n;i++){
      const k=read(depth+1);requireValid(typeof k==="string" && !(k in obj));obj[k]=read(depth+1)
    }
    return obj
  }
  const result=read();requireValid(pos===data.length);return result
}
async function unpack(file,key,buffers){
  requireValid(file.size<=limit && file.size>39)
  const bytes=await file.arrayBuffer(),header=new DataView(bytes),kind=header.getUint8(6)
  if(header.getUint32(0)!==0x414e494d || header.getUint8(4)!==1 || header.getUint8(5)!==1 || ![1,2].includes(kind)) throw Error("unsupported")
  requireValid(header.getUint32(7)===bytes.byteLength-23)
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:new Uint8Array(bytes,11,12),additionalData:new Uint8Array(bytes,0,23)},key,bytes.slice(23)).catch(()=>{throw Error("auth")})
  buffers.push(new Uint8Array(plain))
  const obj=decode(plain)
  requireValid(typeof obj?.request_id==="string" && /^[a-f0-9]{32}$/.test(obj.request_id))
  if(kind===1)requireValid(typeof obj.prompt==="string" && typeof (obj.negative_prompt??"")==="string" && !("status" in obj))
  else requireValid(["ok","error"].includes(obj.status) && !("prompt" in obj))
  const images=kind===1?obj.references??[]:obj.images??[]
  requireValid(Array.isArray(images) && (kind===1 || (obj.status==="ok"?images.length>0:!images.length)))
  const digest=kind===1?Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join(""):null
  return {kind,obj,images,digest}
}
function png(data){
  requireValid(data instanceof Uint8Array && data.length>=45)
  const view=new DataView(data.buffer,data.byteOffset,data.length)
  requireValid(view.getUint32(0)===0x89504e47 && view.getUint32(4)===0x0d0a1a0a && view.getUint32(8)===13 && view.getUint32(12)===0x49484452)
  const w=view.getUint32(16),h=view.getUint32(20)
  requireValid(w>0&&h>0&&w<=8192&&h<=8192)
  for(let i=8;i<data.length;){
    const len=view.getUint32(i),type=view.getUint32(i+4)
    requireValid(type!==0x6163544c && (type!==0x49484452 || i===8))
    i+=12+len;requireValid(i<=data.length)
    if(type===0x49454e44){requireValid(i===data.length && !len);return w*h}
  }
  throw Error("invalid")
}
const $=id=>document.getElementById(id), files=$("files"),keyFile=$("key"),output=$("output"),statusBox=$("status"),button=$("open")
let epoch=0,urls=[]
function clearView(full=true){
  epoch++
  if(full){files.value="";keyFile.value=""}
  output.replaceChildren()
  for(const u of urls)URL.revokeObjectURL(u)
  urls=[]
  statusBox.textContent="";statusBox.className=""
  const n=files.files.length,k=keyFile.files[0]
  $("fileText").textContent=n?n+" 件を選択済み":"ファイルを選択"
  $("keyText").textContent=k?"鍵を選択済み":"鍵ファイルを選択"
  files.parentElement.classList.toggle("ready",!!n)
  keyFile.parentElement.classList.toggle("ready",!!k)
  button.disabled=!n||!k
  if(n>2 || [...files.files].some(f=>f.size>limit) || (k&&k.size!==32)){
    statusBox.className="error";statusBox.textContent="暗号化ファイルは各 32 MiB 以内で最大 2 件、鍵は 32 バイトです。";button.disabled=true
  }
}
function add(parent,tag,text){
  const el=document.createElement(tag);el.textContent=text;parent.append(el);return el
}
async function run(){
  const list=[...files.files],secret=keyFile.files[0],buffers=[]
  clearView()
  const id=epoch
  statusBox.textContent="認証・復号中…"
  try{
    requireValid(list.length>0 && list.length<=2 && secret.size===32)
    const raw=new Uint8Array(await secret.arrayBuffer())
    buffers.push(raw)
    const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"])
    raw.fill(0)
    const items=[]
    for(const file of list){
      if(epoch!==id)return
      items.push(await unpack(file,key,buffers))
    }
    if(epoch!==id)return
    items.sort((a,b)=>a.kind-b.kind)
    if(items.length===2 && (items[0].kind===items[1].kind || items[0].digest!==items[1].obj.request_sha256 || items[0].obj.request_id!==items[1].obj.request_id))throw Error("pair")
    const fragment=document.createDocumentFragment(),pending=[]
    let pixels=0
    for(const {kind,obj,images} of items){
      const card=add(fragment,"article","")
      add(card,"h2",kind===1?"プロンプト":"生成結果")
      function field(label,value){
        if(value==null)return
        requireValid(["string","bigint","number"].includes(typeof value))
        add(card,"h3",label);add(card,"pre",String(value))
      }
      function image(data,label){
        pixels+=png(data)
        requireValid(pixels<=32*1024*1024)
        const img=add(card,"img","")
        img.alt=label
        const url=URL.createObjectURL(new Blob([data],{type:"image/png"}));urls.push(url)
        img.src=url;pending.push(img.decode().catch(()=>false))
      }
      if(kind===1){
        field("Positive",obj.prompt);field("Negative",obj.negative_prompt)
        for(const k of ["model","width","height","steps","sampler","cfg"])field(k,obj[k])
        if(obj.init_image){add(card,"h3","初期画像");image(obj.init_image,"初期画像")}
        if(images.length)add(card,"h3","参照画像")
      }else{
        if(obj.status==="error"){add(card,"p","画像生成に失敗しました。");field("エラー",obj.error)}
        field("処理時間 (ms)",obj.duration_ms)
        if(items.length===1)add(card,"p","プロンプトの表示には対応する Request が必要です。")
      }
      images.forEach((data,i)=>image(data,(kind===1?"参照":"生成")+"画像 "+(i+1)))
      field("Seed",obj.seed);field("Request ID",obj.request_id)
    }
    requireValid((await Promise.all(pending)).every(result=>result!==false))
    if(id!==epoch)return
    output.append(fragment);statusBox.textContent="認証と復号が完了しました。"
  }catch(e){
    if(id!==epoch)return
    clearView();statusBox.className="error"
    statusBox.textContent=({auth:"認証できません。鍵とファイルを確認してください。",pair:"同じ依頼の Request と Response を選択してください。",unsupported:"未対応の形式です。"})[e.message]||"データが不正、または表示上限を超えています。"
  }finally{for(const b of buffers)b.fill(0)}
}
for(const el of [files,keyFile])el.onchange=()=>clearView(false)
button.onclick=run
$("reset").onclick=()=>clearView()
for(const event of ["pagehide","pageshow"])window.addEventListener(event,()=>clearView())
for(const event of ["dragover","drop"])window.addEventListener(event,e=>{if(e.target!==files && e.target!==keyFile)e.preventDefault()})
clearView()
