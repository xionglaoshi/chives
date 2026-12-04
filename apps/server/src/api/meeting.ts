// Membership is explicitly maintained independently of the Bot market.
export const meetingSeats=['analyst','cio','ceo','cro','trader'] as const;
export type Seat=typeof meetingSeats[number];
export type Ballot='赞同'|'反对'|'弃权';
export interface MeetingSpeech {bot:Seat; task:string; state:'waiting'|'thinking'|'ready'|'raised'|'read'|'failed'|'cancelled'; text:string; note:string; vote?:Ballot; error?:string}
export interface MeetingRound {id:string;key:string;kind:'question'|'vote'; question:string; files:string[];at:string;questionNote:string;state:'queued'|'working'|'done'|'interrupted'|'failed'; speeches:MeetingSpeech[];summary:string;error:string}
export interface MeetingOpening {greeting:string;proposal:string;sources:string[]}
export interface MeetingClosing { at:string; conclusion:string; reason?:string }
export interface Meeting {resumedAt?:string; pastClosings?:MeetingClosing[];opening?:MeetingOpening;id:string; at:string;topic:string;phase:'open'|'closing'|'close-failed'|'closed';end:string;closeReason?:string;rounds:MeetingRound[];conclusion:string;error:string;memoryNotice:string;revision:number}
export interface MeetingEntry {id:string;at:string;topic:string}
