'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {buildArgs,boundedResult,searchError,isContentBlocked}=require('../../alongside-web');
test('Tavily search parameters map to literal argv without shell or positional option injection',()=>{
  const a=buildArgs('search',{query:'--output /tmp/not-a-command; $(id)',max_results:20,search_depth:'advanced',topic:'news',time_range:'week',start_date:'2026-01-01',end_date:'2026-12-31',include_domains:['example.com'],exclude_domains:['other.example'],country:'china',include_answer:'advanced',include_raw_content:'markdown',include_images:true,include_image_descriptions:true,chunks_per_source:3,client_name:'alongside'});
  for(const s of ['--json','--depth','advanced','--max-results','20','--topic','news','--include-domains','example.com','--include-raw-content','markdown','--include-images','--include-image-descriptions','--chunks-per-source','--client-name'])assert.ok(a.includes(s),s);
  assert.deepEqual(a.slice(-2),['--','--output /tmp/not-a-command; $(id)']);
  assert.ok(buildArgs('search',{query:'q',max_results:0}).includes('0'));
  for(const invalid of [{query:'q',output:'/tmp/file'},{query:'q',api_key:'secret'},{query:'q',max_results:21},{query:'q',max_results:'5'},{query:'q',include_images:'yes'},{query:'q',start_date:'2026-02-31'},{query:'q',start_date:'2026-03-01',end_date:'2026-01-01'},{query:'q',include_domains:['https://example.com']},{query:'q',depth:'basic',search_depth:'advanced'},null])assert.throws(()=>buildArgs('search',invalid),e=>e.status===400);
});
test('extract supports multiple URLs, ranking, format, timeout and rejects credentials/options',()=>{
  const a=buildArgs('extract',{urls:['https://example.com/a','https://example.com/b'],query:'topic',chunks_per_source:5,extract_depth:'advanced',format:'text',include_images:true,timeout:60});assert.deepEqual(a.slice(-3),['--','https://example.com/a','https://example.com/b']);assert.ok(a.includes('--extract-depth'));
  for(const v of [{url:'file:///etc/passwd'},{url:'https://user:pass@example.com'},{url:'--output'},{urls:[]},{urls:Array(21).fill('https://example.com')},{url:'https://example.com',chunks_per_source:1},{url:'https://example.com',timeout:61}])assert.throws(()=>buildArgs('extract',v));
});
test('bounded results retain all sources, longer contents, explicit truncation and neutral failures',()=>{
  const data={results:Array.from({length:20},(_,i)=>({url:'https://example.com/'+i,title:'source'+i,content:'x'.repeat(1000),raw_content:'中'.repeat(100000)})),failed_results:[{url:'https://bad.example',error:'unsafe raw upstream detail'}]};
  const b=boundedResult(data);assert.equal(b.results.length,20);assert.equal(b.results[19].url,'https://example.com/19');assert.ok(b.results[0].raw_content.length>24000);assert.equal(b.truncated,true);assert.ok(!JSON.stringify(b).includes('unsafe raw upstream detail'));
  assert.equal(searchError({message:'Command failed secret query api-key'}).code,'SEARCH_FAILED');
  assert.equal(searchError({},'',JSON.stringify({error:'content policy violation, secret query'})).code,'CONTENT_BLOCKED');
  assert.ok(!searchError({},'401 secret-token').message.includes('secret-token'));
  assert.equal(isContentBlocked({code:'content_policy_violation'}),true);assert.equal(isContentBlocked('HTTP 422 invalid schema'),false);
});
