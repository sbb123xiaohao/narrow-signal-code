import test from 'node:test';
import assert from 'node:assert/strict';
import { indexSource } from '../dist/shared/source-preview.js';

test('preview line numbers and offsets agree for empty, LF, CRLF and classic CR files',()=>{
  assert.equal(indexSource('').count,0);
  assert.equal(indexSource('\r\n').count,1);
  for(const eol of ['\n','\r\n','\r']){
    const index=indexSource(['one','','😀 foo',''].join(eol));
    assert.equal(index.count,3);
    assert.equal(index.line(2),'');
    assert.equal(index.line(3),'😀 foo');
    assert.deepEqual(index.at(index.find('FOO')[0]),{line:3,column:4});
  }
});

test('preview search treats punctuation as literal text and retains all repeated matches',()=>{
  const index=indexSource('İ\r.*[0] 😀.*[0]\n$^(){}|\\\r\nlast');
  assert.deepEqual([...index.find('.*[0]')].map(index.at),[{line:2,column:1},{line:2,column:9}]);
  assert.deepEqual(index.at(index.find('$^(){}|\\')[0]),{line:3,column:1});
  assert.equal(index.find('not present').length,0);
  assert.equal(index.find('').length,0);
});

test('preview indexing is bounded for dense files at the inspection limit',()=>{
  const size=2*1024*1024;
  const index=indexSource('\n'.repeat(size-1)+'Z');
  assert.equal(index.count,size);
  assert.deepEqual(index.at(index.find('Z')[0]),{line:size,column:1});
  assert.equal(index.line(size),'Z');
  assert.equal(indexSource('a'.repeat(size)).find('a').length,size);
});
