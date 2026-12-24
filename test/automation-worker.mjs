import {DatabaseSync} from 'node:sqlite';
import {tick} from '../dist/scheduler/runner.js';
const db=new DatabaseSync(process.argv[2]);
db.exec('PRAGMA busy_timeout=3000');
process.on('message',at=>process.send(tick(db,String(process.pid),at)));
process.send('ready');
