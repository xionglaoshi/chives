export type Budget={enabled:boolean;dailyCalls:number|null;monthlyCalls:number|null};
export type Row={bot:string;name:string;budget:Budget;calls:{daily:number;monthly:number}};

export function modelLimit(row:Row){
  const scope=row.bot==='*'?'全部 Bot':'该 Bot';
  const {enabled,dailyCalls,monthlyCalls}=row.budget;
  if(!enabled)return scope+' 已暂停自动运行';
  if(dailyCalls===0||monthlyCalls===0)return scope+' 的自动模型调用上限为 0';
  if(monthlyCalls!==null&&row.calls.monthly>=monthlyCalls)return scope+' 已用完本月自动模型调用额度';
  if(dailyCalls!==null&&row.calls.daily>=dailyCalls)return scope+' 已用完今日自动模型调用额度';
  return '';
}
