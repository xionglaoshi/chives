// Directory-relative builds are served at / or at the private server's single configured segment.
export const mount = typeof window==='undefined'?'':(/^\/([a-z0-9][a-z0-9_-]{0,62})\/(?:index\.html|provider-callback\.html)?$/i.exec(window.location.pathname)?.[1]??'');
export function appPath(path: string): string {
  return (mount ? '/'+mount : '') + path;
}

export function openQuestionnaire(from: 'settings' | 'workspace') {
  const query = from === 'workspace' ? '?interview=1&from=workspace' : '?interview=1';
  window.location.assign(appPath('/' + query));
}

/** The standalone questionnaire must leave its own entry point on submission. */
export function openCeoTask(taskId:string, options:{questionnaire?:boolean;clarification?:boolean}={}) {
  const query=new URLSearchParams({task:taskId});
  if(options.clarification) query.set('clarify','1');
  const hash='#/bot/advisor?'+query.toString();
  if(options.questionnaire) window.location.replace(appPath('/'+hash));
  else window.location.hash=hash;
}

export const ideasEnabled=typeof document==='undefined'||!document.querySelector('meta[name="chives-ideas"][content="off"]');
