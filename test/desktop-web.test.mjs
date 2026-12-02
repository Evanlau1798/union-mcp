import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { desktopCommand } from '../dist/desktop-actions.js';
import { drawSetOfMarks } from '../dist/desktop-marks.js';

const png = (width,height) => {
  const image=new PNG({width,height}); image.data.fill(255);
  return {type:'image',mimeType:'image/png',data:PNG.sync.write(image).toString('base64')};
};
const view = {provider:'cua-driver',window:{id:'w-100',pid:1000},refs:[
  {element:1,ref_id:'snapshot:1',bounds:{x:960,y:520,width:96,height:80}},
],pixels:{width:1456,height:788,bounds:{x:0,y:0,width:1920,height:1040}}};

test('background gestures without a verified window-only route are refused before dispatch',()=>{
  const aligned={...view,pixels:{width:96,height:64,bounds:{x:0,y:0,width:96,height:64}},
    refs:[{element:1,ref_id:'snapshot:1',bounds:{x:10,y:20,width:20,height:20}}]};
  for(const input of [
    {action:'drag',from:{coordinate:[10,20]},to:{coordinate:[50,60]}},
    {action:'click',coordinate:[10,20]},
    {action:'double_click',element:1},
    {action:'right_click',element:1},
  ]) assert.throws(()=>desktopCommand({...input,delivery:'background'},aligned,'namespace'),{code:'UNSUPPORTED_CAPABILITY'});
  assert.equal(desktopCommand({action:'click',element:1,delivery:'background'},aligned,'namespace').args.element_token,'snapshot:1');
});

test('uniformly downscaled window images map AX marks and element pixels into the same screenshot',()=>{
  const result=drawSetOfMarks(png(1456,788),view.pixels,view.refs);
  assert.deepEqual(result.marked,[1]);
  const image=PNG.sync.read(Buffer.from(result.image.data,'base64'));
  const offset=(394*image.width+728)*4;
  assert.deepEqual([...image.data.subarray(offset,offset+3)],[17,47,118]);
  const action=desktopCommand({action:'double_click',element:1,delivery:'foreground'},view,'namespace');
  assert.deepEqual([action.args.x,action.args.y],[764,424]);
  const local=desktopCommand({action:'click',coordinate:[728,394],delivery:'foreground'},view,'namespace');
  assert.deepEqual([local.args.x,local.args.y],[728,394]);
});

test('a cropped one-pixel border is accounted for without treating arbitrary cropping as scaling',()=>{
  const framed={...view,pixels:{width:704,height:510,bounds:{x:482,y:229,width:706,height:512}},
    refs:[{element:1,ref_id:'snapshot:1',bounds:{x:483,y:230,width:20,height:20}}]};
  const action=desktopCommand({action:'double_click',element:1,delivery:'foreground'},framed,'namespace');
  assert.deepEqual([action.args.x,action.args.y],[10,10]);
  assert.throws(()=>drawSetOfMarks(png(96,64),{width:96,height:64,bounds:{x:0,y:0,width:120,height:64}},[]),{code:'DESKTOP_COORDINATES_UNCONFIRMED'});
});
