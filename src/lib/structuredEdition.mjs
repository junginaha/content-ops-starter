import {createEditionDraft} from './inclusiveEdition.mjs';
// Produces structured XHTML for later EPUB packaging; not an EPUB or certification.
const escapeXml=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
export function createStructuredEdition(input){
 const draft=createEditionDraft(input);
 const sections=input.sections;
 if(!Array.isArray(sections)||!sections.length) throw new Error('Explicit sections required');
 for(const s of sections){
  if(typeof s?.heading!=='string'||!s.heading.trim()||typeof s?.body!=='string') throw new Error('Invalid section');
 }
 const reconstructed=sections.map(s=>s.heading+'\n'+s.body).join('\n\n');
 if(reconstructed!==draft.sourceText) throw new Error('Source mismatch');
 const nav=sections.map((s,i)=>'<li><a href="#s'+i+'">'+escapeXml(s.heading)+'</a></li>').join('');
 const body=sections.map((s,i)=>'<section aria-labelledby="s'+i+'"><h2 id="s'+i+'">'+escapeXml(s.heading)+'</h2><p style="white-space:pre-wrap">'+escapeXml(s.body)+'</p></section>').join('');
 const xhtml='<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="'+draft.language+'" xml:lang="'+draft.language+'"><head><title>'+escapeXml(input.title)+'</title></head><body><main><h1>'+escapeXml(input.title)+'</h1><p>'+escapeXml(input.author)+'</p><nav aria-label="'+(draft.language==='ko'?'목차':'Contents')+'"><ol>'+nav+'</ol></nav>'+body+'</main></body></html>';
 return {...draft,xhtml,sectionCount:sections.length,accessibilityStatus:'unverified'};
}
