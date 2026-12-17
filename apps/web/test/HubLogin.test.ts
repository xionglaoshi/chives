import {it,expect,vi,afterEach} from 'vitest'
import {fireEvent} from '@testing-library/react'
import {mountLogin} from '../../../market/login-panel.mjs'
const links={terms:'https://example.test/terms',privacy:'https://example.test/privacy'}
let stop
function setup(sms,options={}){
 document.body.innerHTML='<main></main>'
 const root=document.querySelector('main')
 stop=mountLogin(root,{...links,sms,...options})
 const form=root.querySelector('form')
 return {form,phone:form.elements.namedItem('phone'),otp:form.elements.namedItem('otp'),
  get:form.querySelector('button'),submit:form.querySelector('[type=submit]'),agree:form.querySelector('[type=checkbox]')}
}
const input=(el,value)=>fireEvent.input(el,{target:{value}})
afterEach(()=>{stop?.();vi.useRealTimers();document.body.replaceChildren()})
it('没有适配器或协议无效时不发送请求',()=>{
 const request=vi.fn()
 const {get,form}=setup({request,verify:vi.fn()},{terms:'bad'})
 expect(get.disabled).toBe(true)
 expect(form.querySelector('[type=password]')).toBeNull()
 get.click()
 expect(request).not.toHaveBeenCalled()
})
it('验证码只对本次号码生效，换号不绕过倒计时',async()=>{
 vi.useFakeTimers()
 const request=vi.fn(),verify=vi.fn()
 const {phone,get,otp,agree,submit,form}=setup({request,verify})
 input(phone,'13800000001')
 await get.onclick()
 expect(get.textContent).toBe('60 秒')
 input(otp,'123456');agree.click()
 expect(submit.disabled).toBe(false)
 input(phone,'13800000002')
 expect(otp.value).toBe('')
 expect(get.disabled).toBe(true)
 fireEvent.submit(form)
 expect(verify).not.toHaveBeenCalled()
 await vi.advanceTimersByTimeAsync(60000)
 await get.onclick()
 expect(request).toHaveBeenLastCalledWith('13800000002',expect.objectContaining({signal:expect.anything()}))
})
it('微信组件失败不影响短信，重复提交只验证一次，失败清码后可重试',async()=>{
 const verify=vi.fn().mockRejectedValueOnce(Error()).mockResolvedValueOnce(undefined)
 const {phone,get,otp,agree,submit,form}=setup({request:vi.fn(),verify},{wechat:()=>{throw Error()}})
 input(phone,'13800000001');await get.onclick()
 input(otp,'123456');fireEvent.submit(form)
 expect(verify).not.toHaveBeenCalled()
 agree.click()
 const a=form.onsubmit({preventDefault(){}})
 fireEvent.submit(form)
 await a
 expect(verify).toHaveBeenCalledTimes(1)
 expect(otp.value).toBe('')
 input(otp,'000098')
 await form.onsubmit({preventDefault(){}})
 expect(verify).toHaveBeenLastCalledWith('13800000001','000098',expect.objectContaining({signal:expect.anything()}))
 expect(submit.disabled).toBe(true)
 expect(otp.value).toBe('')
})
it('页面卸载后迟到的发送响应不再创建定时器',async()=>{
 vi.useFakeTimers()
 let finish
 const {phone,get}=setup({request:()=>new Promise(r=>{finish=r}),verify:vi.fn()})
 input(phone,'13800000001')
 const pending=get.onclick()
 stop();finish();await pending
 expect(vi.getTimerCount()).toBe(0)
})
it('短信请求超时可重试，旧响应不能激活新号码，退出取消验证',async()=>{
 vi.useFakeTimers()
 let finish,first,second
 const request=vi.fn().mockImplementationOnce((_,{signal})=>{first=signal;return new Promise(r=>{finish=r})})
 const verify=vi.fn((_,code,{signal})=>{second=signal;return new Promise(()=>{})})
 const {phone,get,otp,agree,form}=setup({request,verify})
 input(phone,'13800000001')
 const pending=get.onclick()
 await vi.advanceTimersByTimeAsync(30000)
 await pending
 expect(first.aborted).toBe(true)
 expect(get.disabled).toBe(false)
 input(phone,'13800000002');finish();await Promise.resolve()
 expect(otp.disabled).toBe(true)
 await get.onclick()
 input(otp,'123456');agree.click()
 const verification=form.onsubmit({preventDefault(){}})
 stop();await verification;await vi.advanceTimersByTimeAsync(0)
 expect(second.aborted).toBe(true)
 expect(vi.getTimerCount()).toBe(0)
})
