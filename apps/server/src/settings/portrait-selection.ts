import { z } from 'zod';
import { portraitQuestion } from './portrait-copy.js';

export type PortraitValue = string | number | boolean | string[] | null;
export type PortraitField = {
  id:string; key:string; label:string; meaning:string; scale:string;
  domain:{kind:string;arguments:(string|number)[]; legacy_arguments?:string[]};
};
export const portraitComment = z.object({
  style:z.string().trim().min(1).max(800),
  analogy:z.string().trim().min(1).max(800),
});
export type PortraitComment = z.infer<typeof portraitComment>;

const industryGroups=[
  {label:'农业与资源',values:['农业','能源与公用事业','有色与原材料','化工']},
  {label:'制造与基建',values:['制造与装备','汽车','地产与建筑','交通与物流']},
  {label:'消费与服务',values:['消费与零售','医药与医疗','金融','传媒与教育']},
  {label:'科技与通信',values:['电子与半导体','软件与互联网','通信']},
];
const benchmarks=['沪深300','中证500','中证全指','恒生指数','标普500','无固定基准'];
const numeric:Record<string,{values:number[];unit:string}>={
  months:{values:[0,3,6,12,18,24,36,60,84,120],unit:'个月'},
  percent:{values:[0,5,10,15,20,30,40,60,80,100],unit:'%'},
  days_median:{values:[1,3,5,10,20,60,120,250,375,500],unit:'个交易日'},
  days_monthly:{values:[0,1,2,3,5,8,12,16,20,31],unit:'天/月'},
};
const tenPointPercent=Array.from({length:11},(_,index)=>index*10);
const percentByTen=new Set(['A17','A18','A35']);
const unknown={label:'暂不确定或不填写',value:null};

// Keep the stored values and their labels paired while ordering the slider by degree.
const directionalOrder: Partial<Record<string,(string|number)[]>>={
  A22:['净取出','大致持平','无固定规律','净投入'],
  A27:[0,'不用估值折价法','按项目定',...numeric['percent']!.values.slice(1)],
  A30:['每周或更少','仅收盘后','不固定','盘中仅固定窗口','盘中可持续跟进'],
  A33:['减','维持','混合','加'],
  A34:['一次','混合','分批'],
};

export function portraitChoices(field:PortraitField) {
  const {kind,arguments:args}=field.domain;
  const multi=kind==='list'||kind==='ordered';
  const range=numeric[kind];
  const copy=portraitQuestion(field.id);
  const numericValues=percentByTen.has(field.id)?tenPointPercent:range?.values??[];
  const values:(string|number|boolean|string[])[]=kind==='boolean'?[true,false]:
    kind==='integer'?Array.from({length:Number(args[1])-Number(args[0])+1},(_,i)=>Number(args[0])+i):
    kind==='year'?args:
    kind==='list'?[[],...industryGroups.flatMap(group=>group.values)]:kind==='text'?benchmarks:[...args.filter(v=>v!=='其他：'),...numericValues];
  let answerIndex=0;
  const options=values.map(value=>{
    if(Array.isArray(value))return {value,label:'没有符合条件的行业'};
    if(multi)return {value,label:String(value)};
    const label=typeof value==='number'&&copy.numeric?copy.numeric(value):copy.answers?.[answerIndex++];
    if(!label)throw new Error('用户画像选项说明缺失：'+field.id+' '+String(value));
    return {value,label};
  });
  if((copy.answers?.length??0)!==answerIndex)throw new Error('用户画像选项说明数量不符：'+field.id);
  const order=directionalOrder[field.id];
  const scale=multi?undefined:order?order.map(value=>{
    const option=options.find(candidate=>candidate.value===value);
    if(!option)throw new Error('用户画像档位排序取值无效：'+field.id+' '+value);
    return option;
  }):kind==='boolean'?[...options].reverse():[
    ...options.filter(option=>typeof option.value==='number'),
    ...options.filter(option=>typeof option.value!=='number'),
  ];
  if(scale&&scale.length!==options.length)throw new Error('用户画像档位排序数量不符：'+field.id);
  return {id:field.id,key:field.key,label:field.label,question:copy.question,
    options:[...options,unknown],multi,scale,unit:range?.unit,groups:kind==='list'?industryGroups:undefined};
}

export function portraitValue(field:PortraitField, value:PortraitValue):boolean {
  if(value===null)return true;
  const {kind,arguments:args}=field.domain;
  const listed=portraitChoices(field).options.some(option=>option.value===value);
  if(Array.isArray(value)){
    const unique=new Set(value);
    if(value.length>40||unique.size!==value.length||value.some(v=>!v.trim()||v.length>120))return false;
    return kind==='list'||kind==='ordered'&&value.length>0&&
      value.every(v=>args.includes(v)&&v!=='其他：'||args.includes('其他：')&&v.startsWith('其他：')&&v.slice(3).trim())&&
      (value.length===1||!value.some(v=>v==='未形成固定方法'||v==='视机会而定'));
  }
  if(kind==='list'||kind==='ordered')return false;
  if(listed||typeof value==='string'&&field.domain.legacy_arguments?.includes(value))return true;
  if(typeof value==='string')return !!value.trim()&&value.length<=160&&
    (kind==='text'||kind==='named'&&args.includes('其他：')&&value.startsWith('其他：')&&!!value.slice(3).trim());
  if(typeof value!=='number'||!Number.isFinite(value))return false;
  if(kind==='year')return Number.isInteger(value)&&value>=1000&&value<=new Date().getFullYear();
  if(kind==='months')return Number.isSafeInteger(value)&&value>=0;
  if(kind==='percent')return value>=0&&value<=100;
  if(kind==='days_median')return value>=1&&Number.isSafeInteger(value*2);
  return kind==='days_monthly'&&value>=0&&value<=31&&Math.round(value*10)/10===value;
}

export function legacyExperienceIndex(value:PortraitValue):number|undefined {
  if(typeof value!=='number')return undefined;
  const years=new Date().getFullYear()-value;
  const index=[1,3,5,7,10,13,16,20].findIndex(bound=>years<bound);
  return index<0?9:index+1;
}
