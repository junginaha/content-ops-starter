import test from 'node:test';
import assert from 'node:assert/strict';
import {createStructuredEdition} from '../src/lib/structuredEdition.mjs';
const input={title:'책',author:'작가',text:'첫 장\n내용 123\n\n둘째 장\n내용 & 끝',sections:[{heading:'첫 장',body:'내용 123'},{heading:'둘째 장',body:'내용 & 끝'}]};
test('creates linked headings and preserves source',()=>{const r=createStructuredEdition(input);assert.equal(r.sourceText,input.text);assert.match(r.xhtml,/href="#s1"/);assert.match(r.xhtml,/id="s1"/);assert.match(r.xhtml,/내용 &amp; 끝/);assert.equal(r.accessibilityStatus,'unverified')});
test('rejects changed numbers',()=>assert.throws(()=>createStructuredEdition({...input,text:input.text.replace('123','124')}),/Source mismatch/));
test('rejects missing structure',()=>assert.throws(()=>createStructuredEdition({...input,sections:[]})));
