import type { z } from 'zod';
import { compositeSchema } from '../api/combined.js';
import { nativeParameterDefinitions } from './fund-native-parameters.js';

export const compositeStrategy=compositeSchema(nativeParameterDefinitions);

export type CompositeStrategy=z.infer<typeof compositeStrategy>;

export function usesFilingVote(spec:{composite?:CompositeStrategy|undefined}){
  return !!spec.composite?.components.some(part=>'source' in part&&part.source.executor==='earnings');
}
