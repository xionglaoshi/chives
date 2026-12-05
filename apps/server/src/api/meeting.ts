// The meeting and employment policy share one roster of permanent seats.
export const meetingSeatNames = {
  ceo: '总经理',
  cef: '首席经济学家',
  cio: '投研总监',
  cro: '风控总监',
  hqr: '量化总监',
  analyst: '个股研究员',
  mmo: '盯盘交易员',
} as const;
export const meetingSeats = Object.keys(meetingSeatNames) as (keyof typeof meetingSeatNames)[];
export type Seat=keyof typeof meetingSeatNames;
export type Ballot='赞同'|'反对'|'弃权';
export interface MeetingSpeech {bot:Seat; task:string; state:'waiting'|'thinking'|'ready'|'raised'|'read'|'failed'|'cancelled'; text:string; note:string; vote?:Ballot; error?:string}
export interface MeetingRound {id:string;key:string;kind:'question'|'vote'; question:string; files:string[];at:string;questionNote:string;state:'queued'|'working'|'done'|'interrupted'|'failed'; speeches:MeetingSpeech[];summary:string;error:string}
export interface MeetingOpening {greeting:string;proposal:string;sources:string[]}
export interface MeetingClosing { at:string; conclusion:string; reason?:string }
export interface Meeting {participants?:Record<string,string>;resumedAt?:string; pastClosings?:MeetingClosing[];opening?:MeetingOpening;id:string; at:string;topic:string;phase:'open'|'closing'|'close-failed'|'closed';end:string;closeReason?:string;rounds:MeetingRound[];conclusion:string;error:string;memoryNotice:string;revision:number}
export interface MeetingEntry {id:string;at:string;topic:string}
