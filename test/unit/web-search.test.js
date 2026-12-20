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

test('single-day date ranges are legal, and CLI argument rejections are not reported as outages',()=>{
  /* Regression (2026-11-06): Tavily refuses start_date === end_date with
     "start_date and end_date cannot be the same". Asking for one day's news is the most
     natural model request, and every such call surfaced as an opaque SEARCH_FAILED that
     the model retried unchanged (14 failed search_web events in one real run). */
  const args=buildArgs('search',{query:'2026-11-06 国际新闻',start_date:'2026-11-06',end_date:'2026-11-06'});
  assert.equal(args.includes('--end-date'),false,'same-day end_date is dropped, not forwarded');
  assert.equal(args[args.indexOf('--start-date')+1],'2026-11-06');
  const range=buildArgs('search',{query:'x',start_date:'2026-11-01',end_date:'2026-11-06'});
  assert.equal(range[range.indexOf('--start-date')+1],'2026-11-01');
  assert.equal(range[range.indexOf('--end-date')+1],'2026-11-06','a genuine multi-day range is preserved');
  assert.throws(()=>buildArgs('search',{query:'x',start_date:'2026-11-07',end_date:'2026-11-06'}),/晚于/);

  const sameDay=searchError({code:4},'','{"error": "start_date and end_date cannot be the same"}');
  assert.equal(sameDay.code,'SEARCH_ARGUMENT');
  assert.equal(sameDay.status,400);
  assert.match(sameDay.message,/start_date|参数/);
  assert.equal(searchError({code:2},'Usage: tvly.py search [OPTIONS]','').code,'SEARCH_ARGUMENT');
  /* A real rate limit / auth error still has to win over the argument branch. */
  assert.equal(searchError({code:4},'','{"error":"429 rate limit exceeded"}').code,'SEARCH_RATE_LIMIT');
  assert.equal(searchError({code:4},'401 unauthorized','').code,'SEARCH_AUTH');
});

test('HTTP 400 from Tavily maps to SEARCH_ARGUMENT and webExtractText uses Tavily with safe fallback',async t=>{
  assert.equal(searchError({code:'400'},'400','{"detail":{"error":"country is only available for general topic"}}').code,'SEARCH_ARGUMENT');
  assert.equal(searchError({code:'400'},'400','{"detail":{"error":"country is only available for general topic"}}').status,400);
  const createWebSearch=require('../../alongside-bridge-web');
  const origFetch=global.fetch;
  t.after(()=>{global.fetch=origFetch;});
  const fakeDb=(key)=>({prepare:()=>({get:()=>({config:JSON.stringify(key?{tavilyKey:key}:{})})})});

  // 1) Tavily extract succeeds -> returns normalized {url,text,truncated}, does not call fallback
  global.fetch=async()=>({ok:true,status:200,text:async()=>JSON.stringify({results:[{url:'https://example.com/a',raw_content:'正文内容 A'}]})});
  let fbCalled=0;
  const okRes=await createWebSearch({db:fakeDb('tvly-test')}).webExtractText('https://example.com/a',new AbortController().signal,'owner',async()=>{fbCalled++;return {url:'https://example.com/a',text:'fallback'};});
  assert.equal(okRes.text,'正文内容 A');assert.equal(fbCalled,0);

  // 2) Tavily returns empty results -> falls back to publicText
  global.fetch=async()=>({ok:true,status:200,text:async()=>JSON.stringify({results:[],failed_results:[{url:'https://example.com/b',error:'failed'}]})});
  const fbRes=await createWebSearch({db:fakeDb('tvly-test')}).webExtractText('https://example.com/b',new AbortController().signal,'owner',async(u)=>{fbCalled++;return {url:u,text:'fallback正文'};});
  assert.equal(fbRes.fallbackReason,'EXTRACT_EMPTY');assert.equal(fbRes.text,'fallback正文');assert.equal(fbCalled,1);

  // 3) CONTENT_BLOCKED never falls back
  global.fetch=async()=>({ok:false,status:422,text:async()=>JSON.stringify({error:'content_policy_violation'})});
  await assert.rejects(()=>createWebSearch({db:fakeDb('tvly-test')}).webExtractText('https://example.com/c',new AbortController().signal,'owner',async()=>{fbCalled++;return {url:'x',text:'nope'};}),e=>e.code==='CONTENT_BLOCKED');
  assert.equal(fbCalled,1);
});

test('extract preserves Tavily rejections and only falls back for recoverable failures or missing configuration',async t=>{
  const web=key=>require('../../alongside-bridge-web')({db:{prepare:()=>({get:()=>({config:JSON.stringify({tavilyKey:key})})})}});
  const url='https://example.com/test',signal=new AbortController().signal;
  let direct=0;
  const read=key=>web(key).webExtractText(url,signal,'alice',async()=>{direct++;return {url,text:'direct'};});
  for(const [status,code] of [[400,'SEARCH_ARGUMENT'],[401,'SEARCH_AUTH'],[403,'SEARCH_AUTH'],[422,'SEARCH_FAILED'],[429,'SEARCH_RATE_LIMIT']]){
    t.mock.method(global,'fetch',async()=>new Response('{}',{status}));
    await assert.rejects(read('dummy'),e=>e.code===code);
    t.mock.restoreAll();
  }
  assert.equal(direct,0);
  t.mock.method(global,'fetch',async()=>new Response('{}',{status:503}));
  assert.equal((await read('dummy')).fallbackReason,'SEARCH_FAILED');
  assert.equal((await read('')).fallbackReason,'NO_TAVILY_KEY');
  assert.equal(direct,2);
  await assert.rejects(web('dummy').webExtractText(url,signal,'alice',async()=>{throw new Error('offline');}),
    e=>e.fallbackReason==='SEARCH_FAILED'&&e.message==='offline');
});
