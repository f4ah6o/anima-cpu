"use strict";
const positive=$("positive"),negative=$("negative"),sealButton=$("seal")
let generated=null
const createLabel=$("newKey").textContent
function dropKey(){
  if(generated)URL.revokeObjectURL(generated.url)
  generated=null
  $("newKey").textContent=createLabel
  $("keyHelp").textContent=""
}
function resetDraft(){
  dropKey()
  positive.value=negative.value=""
  sealButton.disabled=true
}
function mode(write){
  clearView()
  resetDraft()
  $("composer").hidden=!write
  $("keyTools").hidden=!write
  files.parentElement.parentElement.hidden=write
  button.hidden=write
  sealButton.hidden=!write
  $("write").setAttribute("aria-pressed",String(write))
  $("view").setAttribute("aria-pressed",String(!write))
}
$("view").onclick=()=>mode(false)
$("write").onclick=()=>mode(true)
$("reset").addEventListener("click",resetDraft)
for(const event of ["pagehide","pageshow"])window.addEventListener(event,resetDraft)
function updateDraft(){
  if(sealButton.hidden)return
  epoch++
  statusBox.textContent=""
  const key=generated?.file??keyFile.files[0]
  if(key && key.size!==32)statusBox.textContent="32 バイトの鍵を選択してください。"
  sealButton.disabled=!positive.value.trim()||key?.size!==32
}
for(const field of [positive,negative])field.oninput=updateDraft
keyFile.addEventListener("change",()=>{dropKey();updateDraft()})
$("newKey").onclick=()=>{
  try{
    if(!generated){
      const name="anima-"+crypto.randomUUID()+".key"
      const bytes=crypto.getRandomValues(new Uint8Array(32))
      try{
        const file=new File([bytes],name,{type:"application/octet-stream"})
        generated={file,url:URL.createObjectURL(file)}
      }finally{bytes.fill(0)}
      clearView()
      $("keyText").textContent="新しい鍵を選択中（クリックで変更）"
      keyFile.parentElement.classList.add("ready")
      $("newKey").textContent="同じ鍵を再ダウンロード"
      updateDraft()
    }
    const link=document.createElement("a")
    link.href=generated.url
    link.download=generated.file.name
    link.click()
    $("keyHelp").textContent=generated.file.name+" を使用します。暗号化する前にダウンロードを確認してください。"
  }catch{
    $("keyHelp").textContent="鍵をダウンロードできません。再試行するか、既存の鍵を選択してください。"
  }
}

// Only text and small unsigned defaults are needed for this Request profile.
function requestBytes(prompt,negativePrompt){
  const encoder=new TextEncoder()
  const request={
    request_id:Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join(""),
    prompt,negative_prompt:negativePrompt,model:"anima-q4",sampler:"euler",
    width:512,height:512,seed:42,cfg:1,steps:4
  }
  const out=new Uint8Array(132096)
  let pos=0
  function prefix(type,n){
    if(n<24)out[pos++]=type+n
    else if(n<256){out[pos++]=type+24;out[pos++]=n}
    else{out[pos++]=type+25;out[pos++]=n>>8;out[pos++]=n&255}
  }
  function text(s){
    const bytes=encoder.encode(s)
    if(bytes.length>65535)throw Error("size")
    prefix(96,bytes.length)
    out.set(bytes,pos);pos+=bytes.length
    bytes.fill(0)
  }
  prefix(160,Object.keys(request).length)
  for(const [name,value] of Object.entries(request)){
    text(name)
    if(typeof value==="string")text(value)
    else prefix(0,value)
  }
  return out.subarray(0,pos)
}
sealButton.onclick=async()=>{
  const id=++epoch,secret=generated?.file??keyFile.files[0]
  let raw,plain
  sealButton.disabled=true
  statusBox.className=""
  statusBox.textContent="暗号化中…"
  try{
    if(secret?.size!==32||!positive.value.trim())throw Error()
    for(const field of [positive,negative]){
      if(field.value.length>65535)throw Error("size")
      if(/<lora|\x00/i.test(field.value))throw Error("prompt")
    }
    plain=requestBytes(positive.value,negative.value)
    raw=new Uint8Array(await secret.arrayBuffer())
    if(id!==epoch)return
    requireValid(raw.length===32)
    const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt"])
    raw.fill(0)
    const header=new Uint8Array(23)
    header.set([65,78,73,77,1,1,1])
    new DataView(header.buffer).setUint32(7,plain.length+16)
    const iv=crypto.getRandomValues(header.subarray(11))
    const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:header},key,plain)
    if(id!==epoch)return
    const link=document.createElement("a")
    link.href=URL.createObjectURL(new Blob([header,ciphertext],{type:"application/octet-stream"}))
    link.download="request.anim"
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    clearView();resetDraft()
    statusBox.textContent="request.anim のダウンロードを開始しました。入力と鍵の選択を消去しました。"
  }catch(e){
    if(id!==epoch)return
    statusBox.className="error"
    statusBox.textContent=({size:"各欄を UTF-8 で 65,535 バイト以内にしてください。",prompt:"LoRA タグとヌル文字は使用できません。"})[e.message]||"暗号化に失敗しました。鍵を確認してください。"
    sealButton.disabled=false
  }finally{raw?.fill(0);plain?.fill(0)}
}
resetDraft()
