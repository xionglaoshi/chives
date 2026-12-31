import type {Store} from '../store/index.js';
import {AppError} from '../errors.js';
import {z} from 'zod';

const ids=['morning','review'];
const patch=z.object({
  title:z.string().trim().min(1).max(40).optional(),
  enabled:z.boolean().optional(),
  weekdaysOnly:z.boolean().optional(),
}).strict();
type Preference=z.infer<typeof patch>&{deleted?:boolean};
const weekday=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Shanghai',weekday:'short'});

export function serviceControls(store:Store,now:()=>Date){
  const key=(id:string)=>'advisor.task.'+id;
  const read=(id:string):Preference=>!ids.includes(id)?{}:store.settings.get<Preference>(key(id))??{};
  function allowed(id:string){
    const p=read(id);
    return !p.deleted&&p.enabled!==false&&(!p.weekdaysOnly||!['Sat','Sun'].includes(weekday.format(now())));
  }
  function change(id:string,body:unknown,remove=false){
    if(id==='suggestions'||id==='estimates')throw new AppError(403,'factory_task','请示与建议和每日客户档案整理始终开启，不能修改或删除。');
    if(!ids.includes(id)||read(id).deleted)throw new AppError(404,'task_not_found','找不到这条任务。');
    const input=patch.safeParse(body);
    if(!input.success||!Object.keys(input.data).length)throw new AppError(400,'task_fields','请检查任务名称和运行设置。');
    store.settings.set(key(id),remove?{deleted:true,enabled:false}:{...read(id),...input.data});
  }
  return {read,allowed,change};
}
