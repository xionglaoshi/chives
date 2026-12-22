import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { MeetingRooms } from '../src/meetings/room.js';

it('opens with a fixed invitation immediately and runs the model only after the first question', async () => {
 const data=mkdtempSync(join(tmpdir(),'meeting-opening-'));
 const model=vi.fn(async()=> '已回应');
 const rooms=new MeetingRooms(data,model);
 try{
  const meeting=rooms.open();
  expect(meeting.opening?.proposal).toContain('「+Bot」邀请其他 Bot 参会');
  expect(rooms.read(meeting.id).meeting.opening?.sources).toEqual([]);
  expect(model).not.toHaveBeenCalled();
  rooms.submit(meeting.id,'question','@总顾问 请解释议题','first');
  await vi.waitFor(()=>expect(meeting.rounds[0]?.state).toBe('done'));
  expect(model).toHaveBeenCalledTimes(1);
 }finally{rooms.shutdown();rmSync(data,{recursive:true,force:true});}
});
