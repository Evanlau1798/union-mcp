import type { DatabaseSync } from 'node:sqlite';
import { validImage } from './dashboard-media.js';
import { check, str, type Row } from './work-data.js';

export function installRoomAvatars(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS work_room_avatars(
    room TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, avatar TEXT NOT NULL)`);
}

export function attachRoomAvatars(db: DatabaseSync, rooms: Row[]) {
  const get = db.prepare('SELECT avatar FROM work_room_avatars WHERE room=?');
  for (const room of rooms) {
    if (room.kind !== 'group') continue;
    const image = get.get(String(room.id));
    if (image) room.avatar = image.avatar;
  }
}

export function validatedAvatar(value: unknown) {
  check(typeof value === 'string' && value.length <= 32768);
  if (value === '') return value;
  const match = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  check(match);
  const bytes = Buffer.from(match[2], 'base64');
  check(bytes.toString('base64') === match[2] && validImage(bytes, match[1], 96));
  check(match[1] === 'image/png'
    ? bytes.readUInt32BE(8) === 13 && bytes.includes('IDAT', 37) && bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
    : bytes.includes(Buffer.from([0xff, 0xda])) && bytes.readUInt16BE(bytes.length - 2) === 0xffd9);
  return value;
}

// Both the approval request and the write run this check inside WorkStore's write transaction.
export function checkRoomAvatar(db: DatabaseSync, actor: string, input: Row) {
  const id = str(input.room_id);
  const room = db.prepare(`SELECT r.name FROM rooms r JOIN members m ON r.id=m.room
    WHERE r.id=? AND r.kind='group' AND NOT r.archived AND m.actor=?`).get(id, actor);
  check(room);
  if (actor !== 'user') {
    check(actor !== 'codex' && db.prepare('SELECT 1 FROM agents WHERE id=? AND NOT archived AND scope IS NULL').get(actor));
    check(input.avatar !== '');
    if (input.task_id !== undefined) {
      check(db.prepare(`SELECT 1 FROM tasks WHERE id=? AND room_id=? AND agent_id=?
        AND status IN ('queued','running','waiting')`).get(str(input.task_id), id, actor));
    }
  }
  validatedAvatar(input.avatar);
  return String(room.name);
}

export function setRoomAvatar(db: DatabaseSync, actor: string, input: Row) {
  checkRoomAvatar(db, actor, input);
  const room_id = str(input.room_id);
  if (input.avatar === '') db.prepare('DELETE FROM work_room_avatars WHERE room=?').run(room_id);
  else db.prepare('INSERT OR REPLACE INTO work_room_avatars(room,avatar) VALUES(?,?)').run(room_id, String(input.avatar));
  return { room_id };
}
