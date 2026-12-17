import {afterEach,it,expect,vi} from 'vitest';
import {mountCasdoor} from '../../../market/casdoor-panel.mjs';
const app={organization:'chives-stage',name:'chives-desktop-stage',clientId:'chives-desktop-stage'};
const query=new URLSearchParams({client_id:app.clientId,response_type:'code',redirect_uri:'http://127.0.0.1:43210/callback',
 scope:'openid profile',state:'s'.repeat(43),nonce:'n'.repeat(43),code_challenge:'c'.repeat(43),code_challenge_method:'S256'});
afterEach(()=>vi.unstubAllGlobals());
it('未接通时双栏不可提交，拒绝意外开放的密码方式',async()=>{
 const root=document.createElement('main'),channels=vi.fn();
 const data={...app,disableSignin:true,enableSignUp:false,enableGuestSignin:false,signinMethods:[{name:'Verification code',rule:'Phone only'}]};
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({status:'ok',data})));
 await mountCasdoor(root,app,channels,query);
 expect(root.textContent).toContain('微信扫码登录');
 expect(root.textContent).toContain('手机号码登录');
 expect(root.querySelectorAll('button:disabled')).toHaveLength(2);
 expect(root.querySelector('input[type=password]')).toBeNull();
 data.signinMethods.push({name:'Password',rule:'All'});
 await mountCasdoor(root,app,channels,query);
 expect(root.querySelector('form')).toBeNull();
 expect(channels).not.toHaveBeenCalled();
});
