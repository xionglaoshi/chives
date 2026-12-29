export const name='chives-creation-model';
export function apply(ctx,config){
  ctx.on('agent/created',({agent})=>{
    const current=agent.model.current();
    if(!current?.provider)throw Error('创建会话无法识别宿主模型供应商');
    agent.model.select({provider:current.provider,model:config.model,reasoningEffort:config.effort});
    const selected=agent.model.current();
    if(selected?.model!==config.model||selected.reasoningEffort!==config.effort)
      throw Error('创建会话所需模型或思考强度不可用');
  });
}
