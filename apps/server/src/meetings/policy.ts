import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors.js';

export const meetingPolicyPath = join('presets', 'meetings', '会议模式管理规范.md');

/** Read at the meeting model boundary so edits apply to the next call, even in an open room. */
export function withMeetingPolicy(repoRoot: string, task: string): string {
  let policy: string;
  try {
    policy = readFileSync(join(repoRoot, meetingPolicyPath), 'utf8').trim();
    if (!policy) throw new Error('empty');
  } catch {
    throw new AppError(503, 'meeting_policy', '无法读取会议模式管理规范。请检查 ' + meetingPolicyPath + ' 后重试。');
  }
  return policy + '\n\n【本次会议任务】\n' + task;
}
