// One headless invocation only. Keep the user's provider, model and saved profile.
export const name = 'chives-brief-reply';

export function apply(ctx) {
  ctx.on('agent/created', ({agent, source}) => {
    if (source === 'resume' || agent.session.header.origin === 'subagent') return;
    const selected = agent.model.current();
    if (selected?.provider === 'deepseek-official' && selected.model === 'deepseek-flash') {
      agent.model.select({...selected, reasoningEffort: 'off'});
    }
  });
}
