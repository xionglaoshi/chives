import { readFileSync } from 'node:fs';
import { parameterSchema,validateParameters } from '../api/combined.js';

export const nativeParameterDefinitions=parameterSchema.parse(
  JSON.parse(readFileSync(new URL('../../../../config/fund-native-parameters.json',import.meta.url),'utf8')),
);
export const validateFundNativeParameters=validateParameters.bind(null,nativeParameterDefinitions);
