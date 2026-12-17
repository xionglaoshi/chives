// Mounted by the identity provider theme. The provider owns challenges, OTP and callback handling.
export function mountLogin(root,{wechat,sms,terms,privacy}={}){
 root.innerHTML=`<div class="login-box">
 <section><h2>微信扫码登录</h2><div class="qr" data-channel="wechat">微信登录待开通</div></section>
 <form><h2>手机号码登录</h2>
 <input type="tel" name="phone" aria-label="手机号码" maxlength="11" autocomplete="tel" placeholder="请输入您的手机号码" pattern="1[3-9][0-9]{9}" required>
 <div class="code"><input name="otp" aria-label="短信验证码" pattern="[0-9]+" autocomplete="one-time-code" inputmode="numeric" placeholder="请输入验证码" required><button type="button">获取验证码</button></div>
 <label><input type="checkbox" required> 我已阅读并同意 <a>服务条款</a> 和 <a>隐私政策</a>，未注册的手机号码将自动创建账号</label>
 <button type="submit">立即登录</button><output aria-live="polite"></output></form></div>`
 const form=root.querySelector('form'),get=form.querySelector('button'),submit=form.querySelector('[type=submit]')
 const status=form.querySelector('output'),phone=form.elements.namedItem('phone')
 const otp=form.elements.namedItem('otp'),agreement=form.querySelector('[type=checkbox]')
 const ready=[terms,privacy].every(x=>{try{return new URL(x).protocol==='https:'}catch{return false}})
 if(ready)form.querySelectorAll('a').forEach((a,i)=>{
  a.href=[terms,privacy][i];a.target='_blank';a.rel='noopener noreferrer'
 })
 let disposeQR,closed=false
 if(wechat&&ready){
  const box=root.querySelector('.qr')
  try{
   box.replaceChildren()
   const mounted=wechat(box)
   Promise.resolve(mounted).then(dispose=>{
    if(typeof dispose==='function'){if(closed)dispose();else disposeQR=dispose}
   }).catch(()=>{if(!closed)box.textContent='微信登录暂不可用'})
  }catch{box.textContent='微信登录暂不可用'}
 }
 form.onsubmit=event=>event.preventDefault()
 if(!ready||typeof sms?.request!=='function'||typeof sms?.verify!=='function'){
  for(const el of form.elements)el.disabled=true
  status.textContent='手机验证码登录待开通'
  return ()=>{closed=true;disposeQR?.()}
 }
 let timer,sentTo='',busy=false,remaining=0,operation
 async function invoke(run){
  const task=new AbortController()
  operation=task
  const timeout=setTimeout(()=>task.abort(),30000)
  const cancelled=new Promise((_,reject)=>task.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}))
  try{return await Promise.race([run(task.signal),cancelled])}
  finally{clearTimeout(timeout);operation=undefined}
 }
 function refresh(){
  phone.readOnly=busy
  agreement.disabled=busy
  get.disabled=busy||remaining>0
  otp.disabled=busy||!sentTo||phone.value!==sentTo
  submit.disabled=otp.disabled||!otp.validity.valid||!agreement.checked
 }
 phone.oninput=()=>{
  if(phone.value!==sentTo){sentTo='';otp.value='';status.textContent=''}
  refresh()
 }
 otp.oninput=agreement.onchange=refresh
 get.onclick=async()=>{
  if(closed||busy||remaining||!phone.reportValidity())return
  const number=phone.value
  busy=true;sentTo='';otp.value='';status.textContent='正在发送验证码…';refresh()
  try{
   await invoke(signal=>sms.request(number,{signal}))
   if(closed)return
   remaining=60;get.textContent='60 秒'
   timer=setInterval(()=>{
    get.textContent=--remaining+' 秒'
    if(!remaining){clearInterval(timer);get.textContent='重新获取';refresh()}
   },1000)
   if(phone.value===number){sentTo=number;status.textContent='验证码已发送'}
   else status.textContent='手机号码已变化，请重新获取验证码'
  }catch{if(!closed)status.textContent='未能发送验证码，请稍后重试'}
  finally{if(!closed){busy=false;refresh();if(sentTo)otp.focus()}}
 }
 form.onsubmit=async event=>{
  event.preventDefault()
  if(closed||busy||!sentTo||sentTo!==phone.value||!agreement.checked||!form.reportValidity())return
  const code=otp.value
  busy=true;status.textContent='正在验证…';refresh()
  try{
   await invoke(signal=>sms.verify(sentTo,code,{signal}))
   if(!closed){clearInterval(timer);get.textContent='已验证';otp.value='';status.textContent='验证成功，请返回 Chives'}
  }catch{
   if(closed)return
   busy=false;otp.value='';status.textContent='验证未完成，请重试';refresh();otp.focus()
  }
 }
 refresh()
 return ()=>{closed=true;operation?.abort();clearInterval(timer);otp.value='';disposeQR?.()}
}
