'use strict';
// Only loaded by the isolated references regression, never by the live bridge.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const provider=require('./alongside-antigravity.js'),create=provider.createAntigravity;
const json=x=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}});
provider.createAntigravity=options=>create({...options,listen:false,fetchImpl:async(url,o)=>{
  if(url.includes('/token'))return json({access_token:'test-reference-access',refresh_token:'test-reference-refresh',expires_in:3600});
  if(url.includes('userinfo'))return json({email:'references@example.test'});
  if(url.includes('loadCodeAssist'))return json({cloudaicompanionProject:'fixture-project'});
  if(url.includes('fetchAvailableModels'))return json({models:{'gemini-3.8-flash':{displayName:'Gemini 3.8 Flash Fixture'}}});
  if(url.includes('streamGenerateContent')){
    const body=JSON.parse(o.body);fs.appendFileSync(path.join(options.root,'model-requests.jsonl'),JSON.stringify(body)+'\n');
    const last=body.request.contents.at(-1).parts,text=last.map(p=>p.text||'').join('\n'),response=last.find(p=>p.functionResponse);
    let parts;
    if(response){
      if(response.functionResponse.response.reference_id===undefined)throw new Error('Missing reference result');
      if(response.functionResponse.response.image_index!==undefined){
        assert.equal(response.functionResponse.parts[0].inlineData.mimeType,'image/jpeg');
        parts=[{text:'已读取 EPUB 书中插图，可以结合这一张图继续讨论。'}];
      }
      else if(response.functionResponse.response.page){
        const r=response.functionResponse.response;
        if(r.page===2)assert.equal(response.functionResponse.parts[0].inlineData.mimeType,'image/jpeg');
        parts=[{text:'已读取 PDF 第 '+r.page+' 页'+(r.crop?'局部图像':'原页')+'，可以围绕这一页讨论。'}];
      }
      else if(response.functionResponse.parts?.length){assert.equal(response.functionResponse.parts[0].inlineData.mimeType,'image/png');parts=[{text:'读取工具把真实图片交给了我，我们可以一起看它。'}];}
      else{assert.ok(response.functionResponse.response.blocks?.length);parts=[{text:'这一段谈的是相伴阅读：把注意力留给原文，再把自己的想法写下来。'}];}
    }else if(/读取EPUB插图/.test(text)){
      const id=/ref-[a-f0-9-]{36}/.exec(text)?.[0];assert.ok(id);
      parts=[{functionCall:{name:'read_reference',args:{id,chapter:0,image_index:0}},thoughtSignature:'epub-signature'}];
    }else if(/读取PDF/.test(text)){
      const id=/ref-[a-f0-9-]{36}/.exec(text)?.[0];assert.ok(id);
      parts=[{functionCall:{name:'read_reference',args:{id,page:2,...(text.includes('局部')?{crop:{x:0.2,y:0.25,width:0.6,height:0.5}}:{})}},thoughtSignature:'pdf-signature'}];
    }else if(/(?:读取工具图片|阅读第二章)/.test(text)){
      const id=/ref-[a-f0-9-]{36}/.exec(text)?.[0];assert.ok(id);
      parts=[{functionCall:{name:'read_reference',args:{id,...(text.includes('阅读第二章')?{chapter:1,offset:7,limit:2}:{})}},thoughtSignature:'reference-signature'}];
    }else if(last.some(p=>p.inlineData)){assert.equal(last.find(p=>p.inlineData).inlineData.mimeType,'image/png');parts=[{text:'图片内容已经收到。你可以告诉我想从哪个细节开始讨论。'}];}
    else parts=[{text:'我们就从你引用的这一段开始读，先保留你的理解。'}];
    return new Response('data: '+JSON.stringify({response:{candidates:[{content:{parts},finishReason:'STOP'}]}})+'\n\n');
  }
  throw new Error('Unexpected fixture URL');
}});
