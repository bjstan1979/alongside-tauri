#!/usr/bin/env node
'use strict';
// Parent must inspect the production build and explicitly authorize this entry.
// ALONGSIDE_REAL_MULTIPAGE_AUTHORIZED=1 node test/e2e/real-multipage-proposals.js
// Uses ONLY synthetic content in a disposable 0700 runtime. Evidence is sanitized
// metadata/check names (0600); no screenshots, payloads, credentials or provider URLs.
const assert=require('node:assert/strict'),tb=require('../_tb');
const {execFileSync}=require('node:child_process');
(async()=>{
 assert.equal(process.env.ALONGSIDE_REAL_MULTIPAGE_AUTHORIZED,'1','real model run requires inspected-build authorization');
 const cfg=tb.modelCfg();assert.ok(cfg,'real model configuration required');
 assert.equal(cfg.model,'gpt-6.1-sol','multipage acceptance requires gpt-6.1-sol only');
 execFileSync(process.execPath,[require.resolve('../browser/pages'),'--run-one','multipage-proposals','--','--real'],{stdio:'inherit'});
})().catch(()=>{console.error('Real multipage acceptance failed; configuration/authorization or sanitized evidence failurePhase identifies the gate. No request or credential payloads logged.');process.exitCode=1;});
