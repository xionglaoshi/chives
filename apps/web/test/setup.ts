import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});

// jsdom does not expose media queries or native dialog actions.
if (!window.matchMedia) Object.defineProperty(window,'matchMedia',{
  configurable:true,value:(media:string)=>({matches:false,media,addEventListener(){},removeEventListener(){}}),
});
