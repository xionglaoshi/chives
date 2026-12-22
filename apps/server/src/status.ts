/** Assembles the cross-cutting runtime status returned by `GET /api/status`. */

import type {
  ChivesStatusDto,
  RuntimeSettingsDto,
  StatusFailureDto,
} from './api/protocol.js';
import { statusFailure } from './failures.js';
import type { MessageRecord, TaskRecord } from './store/index.js';

export const ENGINE_NAMES: Readonly<Record<number, string>> = {
  [Number(process.env.CHIVES_RADAR_PORT??18975)]: 'chives-radar',
  [Number(process.env.CHIVES_COMPASS_PORT??18976)]: 'chives-compass',
  [Number(process.env.CHIVES_SIGNALS_PORT??18977)]: 'chives-signals',
  [Number(process.env.CHIVES_MCP_DATA_PORT??18972)]: 'chives-data',
  [Number(process.env.CHIVES_STRATEGY_PORT??18979)]: 'chives-strategy',
};

export interface StatusInput {
  runtime: RuntimeSettingsDto;
  /** Newest first, as returned by `store.tasks.listWithErrorCode`. */
  errors: readonly TaskRecord[];
  noticeFor: (taskId: string) => MessageRecord | undefined;
  now: Date;
}

export function buildStatus(input: StatusInput): ChivesStatusDto {
  const failures: StatusFailureDto[] = [];
  for (const task of input.errors) {
    const failure = statusFailure(task, input.noticeFor);
    if (failure !== null) failures.push(failure);
  }
  const firstOf = (codes: readonly StatusFailureDto['code'][]): StatusFailureDto | null =>
    failures.find((failure) => codes.includes(failure.code)) ?? null;
  return {
    ok: true,
    updatedAt: input.now.toISOString(),
    harness: {
      ...input.runtime.harness,
      lastError: firstOf(['harness_unavailable', 'harness_crashed']),
    },
    engines: input.runtime.engines.map((engine) => ({
      ...engine,
      name: ENGINE_NAMES[engine.port] ?? `engine-${engine.port}`,
    })),
    network: { lastError: firstOf(['network']) },
    lastModelError: firstOf(['model_quota', 'model_auth']),
  };
}
