import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

interface Mount {
  roles:string[];
  mcp?:string[];
  skills?:string[];
  tools?:string[];
}
interface Plugin {
  id:string;
  name:string;
  description:string;
  access:string;
  mounts:Mount[];
}
const registry=JSON.parse(readFileSync(resolve(import.meta.dirname,'../../../../config/builtin-plugins.json'),'utf8')) as {
  author:string;homepage:string;repository:string;version:string;plugins:Plugin[];
};
const {plugins,...publisher}=registry;

export const builtinPlugins=plugins.map(({mounts,...plugin})=>({
  ...plugin,...publisher, roles:[...new Set(mounts.flatMap(m=>m.roles))]
}));

export function builtinAssets(role:string) {
  const mounts=plugins.flatMap(plugin=>plugin.mounts.filter(mount=>mount.roles.includes(role)));
  return {
    mcp:[...new Set(mounts.flatMap(mount=>mount.mcp??[]))],
    skills:[...new Set(mounts.flatMap(mount=>mount.skills??[]))],
    tools:[...new Set(mounts.flatMap(mount=>mount.tools??[]))]
  };
}
