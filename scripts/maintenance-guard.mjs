export {requireIdleWork} from '../dist/maintenance.js';
import path from 'node:path';
import {readFile} from 'node:fs/promises';

export async function requireIdle(targets) {
  for (const target of targets) {
    let state;
    try { state = JSON.parse(await readFile(path.join(target.state_directory, 'state.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!state || state.version !== 1 || !state.jobs || !state.operations || typeof state.jobs !== 'object' || typeof state.operations !== 'object' || Array.isArray(state.jobs) || Array.isArray(state.operations)) throw new Error('Invalid durable state.');
    if (Object.values(state.jobs).some(job => ['running', 'queued'].includes(job.status)) ||
        Object.values(state.operations).some(op => ['reserved', 'dispatched'].includes(op.dispatch_state))) throw new Error('Active work prevents updates.');
  }
}
