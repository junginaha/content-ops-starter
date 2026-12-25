import test from 'node:test';
import assert from 'node:assert/strict';
import {createEditionDraft,splitNarration} from '../src/lib/inclusiveEdition.mjs';
test('preserves Korean text and numbers',()=>{const text='첫 문장 123\n둘째 문장';const r=createEditionDraft({title:'책',author:'작가',text});assert.equal(r.sourceText,text);assert.equal(r.narrationText,text);assert.ok(r.largePrintHtml.includes(text));assert.equal(r.requiresReview,true)});
test('escapes injected markup',()=>{const r=createEditionDraft({title:'<script>',author:'A',text:'<img onerror=x>'});assert.ok(!r.largePrintHtml.includes('<script>'));assert.ok(r.largePrintHtml.includes('&lt;img onerror=x&gt;'))});
test('rejects missing source',()=>assert.throws(()=>createEditionDraft({title:'책',author:'A',text:''})));
test('narration chunks preserve unicode',()=>{const t='가😀나\n123';assert.equal(splitNarration(t,2).join(''),t)});
