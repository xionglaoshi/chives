import { describe, expect, it } from 'vitest';

import { readRoute, routeHash, settingsHash } from '../src/utils/routes';

describe('routes', () => {
  it('opens opportunity boards by default and opens the market via its own link',()=>{
    for (const hash of ['', '#/', '#/workspace/trends'])
      expect(readRoute(hash)).toEqual({name:'workspace',tool:'trends'});
    expect(readRoute('#/workspace/market')).toEqual({name:'workspace',tool:'market'});
  });

  it('parses and renders the settings route', () => {
    expect(readRoute('#/settings')).toEqual({ name: 'settings' });
    expect(routeHash({ name: 'settings' })).toBe('#/settings');
    expect(settingsHash()).toBe('#/settings');
  });

  it('keeps bot routes unchanged', () => {
    expect(readRoute('#/bot/expert')).toEqual({ name: 'conversation', botId: 'expert' });
    expect(readRoute('#/bot/expert/profile')).toEqual({ name: 'profile', botId: 'expert' });
    expect(routeHash({ name: 'profile', botId: 'expert' })).toBe('#/bot/expert/profile');
  });
});
