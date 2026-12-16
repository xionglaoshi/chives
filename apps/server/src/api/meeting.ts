// The meeting and employment policy share one roster of permanent seats.
export const meetingSeatNames: Record<string,string> = {
  advisor: '总顾问',
  wave_fund: '主升浪',
};
export const meetingSeats = Object.keys(meetingSeatNames) as (keyof typeof meetingSeatNames)[];
export type Seat=string;
export type Ballot='赞同'|'反对'|'弃权';
export interface MeetingSpeech {bot:Seat; task:string; state:'waiting'|'thinking'|'ready'|'raised'|'read'|'failed'|'cancelled'; text:string; note:string; vote?:Ballot; error?:string}
export interface MeetingRound {attendees?:Seat[];id:string;key:string;kind:'question'|'vote'; question:string; files:string[];at:string;questionNote:string;state:'queued'|'working'|'done'|'interrupted'|'failed'; speeches:MeetingSpeech[];summary:string;error:string}
export interface MeetingOpening {greeting:string;proposal:string;sources:string[]}
export interface MeetingClosing { at:string; conclusion:string; reason?:string }
// Keep display names for archived speeches even after a guest leaves the meeting.
export interface Meeting {attendees?:Seat[];participants?:Record<string,string>;resumedAt?:string; pastClosings?:MeetingClosing[];opening?:MeetingOpening;id:string; at:string;topic:string;phase:'open'|'closing'|'close-failed'|'closed';end:string;closeReason?:string;rounds:MeetingRound[];conclusion:string;error:string;memoryNotice:string;revision:number}
export interface MeetingEntry {id:string;at:string;topic:string}
