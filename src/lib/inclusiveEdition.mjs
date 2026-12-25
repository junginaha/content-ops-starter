// Local-first edition generator. No network calls or customer data persistence.
const esc = s => s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function createEditionDraft({title,author,text,language='ko'}={}) {
  for(const [key,value] of Object.entries({title,author,text})) {
    if(typeof value!=='string'||!value.trim()) throw new Error('Required: '+key);
    if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) throw new Error('Invalid control character: '+key);
  }
  if(!/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(language)) throw new Error('Invalid language');
  const body='<div style="white-space:pre-wrap">'+esc(text)+'</div>';
  const html='<!doctype html><html lang="'+language+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+'</title><style>body{max-width:38em;margin:auto;padding:1.5em;font-family:system-ui,sans-serif;line-height:1.8;overflow-wrap:anywhere;font-size:24px} @media print{body{font-size:20pt;color:black;background:white}}</style></head><body><main><h1>'+esc(title)+'</h1><p>'+esc(author)+'</p>'+body+'</main></body></html>';
  return {sourceText:text,largePrintHtml:html,narrationText:text,language,status:'draft',requiresReview:true};
}
export function splitNarration(text,maxChars=200) {
  if(typeof text!=='string'||!Number.isInteger(maxChars)||maxChars<2) throw new Error('Invalid narration input');
  const chars=Array.from(text),chunks=[];
  for(let i=0;i<chars.length;i+=maxChars) chunks.push(chars.slice(i,i+maxChars).join(''));
  return chunks;
}
