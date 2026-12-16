import {getDocument} from 'unpdf/pdfjs';

// Receive bytes only, never a URL or a user-supplied file path.
async function extract(){
  const chunks:Buffer[]=[];
  for await(const chunk of process.stdin)chunks.push(chunk);
  const task=getDocument({
    data:new Uint8Array(Buffer.concat(chunks)),enableXfa:false,useWasm:false,
    useSystemFonts:false,disableFontFace:true,verbosity:0,stopAtErrors:true
  });
  const offset=Number(process.argv[2]),limit=Number(process.argv[3]);
  let text='',index=0;
  try{
    const pdf=await task.promise;
    for(let n=1;n<=pdf.numPages;n++){
      const page=await pdf.getPage(n);
      const {items}=await page.getTextContent();
      const line=items.map(item=>'str' in item?item.str+(item.hasEOL?'\n':''):'').join('');
      page.cleanup();
      for(const char of (n>1?'\n':'')+line){
        if(index>=offset+limit)return {text,next:index};
        if(index++>=offset)text+=char;
      }
    }
    return {text,next:null};
  }finally{await task.destroy()}
}

extract().then(result=>process.stdout.write(JSON.stringify(result)),()=>{process.exitCode=1});
