export type Security={code:string;name:string};

export function securityLabel({code,name}:Security){
 return name.replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu,'')+' · '+code;
}
