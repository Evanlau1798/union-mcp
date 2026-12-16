// A quotation must never trigger an @mention in its destination room.
export function quote(title:string,sender:string,text:string){
  return '\n> '+[title+' · '+sender,text].join('\n').replace(/@/g,'＠').replace(/\r\n?|\n/g,'\n> ')+'\n';
}
