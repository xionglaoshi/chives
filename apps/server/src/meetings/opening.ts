import type {MeetingOpening} from '../api/meeting.js';

export function defaultOpening():MeetingOpening {
 return {
  greeting:'我是您的总顾问。',
  proposal:'点击上方「+Bot」邀请其他 Bot 参会，然后在下方输入议题。',
  sources:[],
 };
}
