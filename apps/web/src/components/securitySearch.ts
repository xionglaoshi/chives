import {pinyin} from 'pinyin-pro';

import {securityLabel,type Security} from './securityLabel';

type IndexedSecurity=Security & {compactName:string;display:string;digits:string;initials:string;sounds:string};
const normalize=(text:string)=>text.normalize('NFKC').replace(/\s+/g,'').toUpperCase();

function soundsOf(text:string){
 return pinyin(text,{toneType:'none',type:'array'});
}

export function indexSecurities(directory:Record<string,string>):IndexedSecurity[]{
 return Object.entries(directory).map(([code,name])=>{
  const compactName=normalize(name);
  const sounds=soundsOf(compactName);
  return {code,name,compactName,display:normalize(securityLabel({code,name})),digits:code.split('.')[0]!,
   initials:sounds.map(sound=>sound[0]).join('').toUpperCase().replace(/[^A-Z0-9]/g,''),sounds:sounds.join(' ')};
 });
}

function oneTypo(needle:string,name:string){
 if(Math.abs(needle.length-name.length)>1)return false;
 const shorter=needle.length<=name.length?needle:name;
 const longer=shorter===needle?name:needle;
 let i=0;
 while(i<shorter.length&&shorter[i]===longer[i])i++;
 if(shorter.length!==longer.length)return shorter.slice(i)===longer.slice(i+1);
 return shorter.slice(i+1)===longer.slice(i+1)||
   (shorter[i]===longer[i+1]&&shorter[i+1]===longer[i]&&shorter.slice(i+2)===longer.slice(i+2));
}

export function searchSecurities(rows:IndexedSecurity[],query:string,{exchangeOnly=false,limit=12}={}){
 const term=normalize(query).replace(/^(SH|SZ|BJ|OF)(\d{6})$/,'$2.$1');
 if(!term)return {matches:[],exact:null};
 const codeQuery=/^\d+(?:\.[A-Z]{0,2})?$/.test(term);
 const initialsQuery=/^[A-Z]+$/.test(term);
 const typoQuery=term.length>=3&&/\p{Script=Han}/u.test(term);
 const sounds=typoQuery?soundsOf(term).join(' '):'';
 const ranked:{stock:IndexedSecurity;rank:number}[]=[];
 for(const row of rows){
  if(exchangeOnly&&!/\.(SH|SZ|BJ)$/.test(row.code))continue;
  let rank:number;
  if(row.code===term||row.digits===term||row.compactName===term||row.display===term)rank=0;
  else if((codeQuery&&row.code.startsWith(term))||(initialsQuery&&row.initials===term)||row.compactName.startsWith(term))rank=1;
  else if((codeQuery&&row.digits.includes(term))||(initialsQuery&&row.initials.startsWith(term))||row.compactName.includes(term))rank=2;
  else if(typoQuery&&row.sounds===sounds)rank=3;
  else if(typoQuery&&oneTypo(term,row.compactName))rank=4;
  else continue;
  ranked.push({stock:row,rank});
 }
 ranked.sort((a,b)=>a.rank-b.rank||a.stock.code.localeCompare(b.stock.code));
 return {matches:ranked.slice(0,limit).map(item=>item.stock),
  exact:ranked[0]?.rank===0&&ranked[1]?.rank!==0?ranked[0].stock:null};
}
