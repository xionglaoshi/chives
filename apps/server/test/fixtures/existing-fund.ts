// Pre-existing accounts for tests of identity, migrations and legacy operations.
// Scope the stub to this synchronous fixture only. HTTP and replay tests use
// the real admission check. There is no fixture switch in the application.
import {vi} from 'vitest';
import {installFundPackage} from '../../src/bots/fund-install.js';
import * as history from '../../src/strategies/creation-history.js';

export const existingFund:typeof installFundPackage=(raw,context)=>{
  if(context.historicalClose||context.selections)throw Error('Legacy fixture must start empty');
  const guard=vi.spyOn(history,'requireReplay').mockImplementation(()=>{});
  try{return installFundPackage(raw,context);}finally{guard.mockRestore();}
};
