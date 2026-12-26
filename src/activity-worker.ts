import { parentPort, workerData } from 'node:worker_threads';
import { queryActivity } from './activity-query.js';

parentPort!.on('message',({filter,threshold})=>{
  try{parentPort!.postMessage(queryActivity(workerData,filter,threshold));}
  catch{parentPort!.postMessage(null);}
});
