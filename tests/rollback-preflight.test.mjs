import test from "node:test";
import assert from "node:assert/strict";
import {BASELINES,prepareRollbackPlan} from "../scripts/rollback-preflight.mjs";
const evidence=Object.fromEntries(["verifiedFreshBackups","verifiedPrivateArtifacts","reconciledInFlightWrites","verifiedCompatibleSchema","verifiedProjects","verifiedWriteSafety","verifiedHostedManifest","reviewedRestoreTree"].map(k=>[k,"synthetic-proof:"+k]));
const sample=()=>({scope:"all",nextSequence:2026120203,current:Object.fromEntries(Object.entries(BASELINES).map(([k,v],i)=>[k,{head:String(i+1).repeat(40),observedHead:String(i+1).repeat(40),baselineSha:v.sha,sequence:2026120202,mode:"compatible-ui",compatibilityCommit:String(i+5).repeat(40)}])),evidence:{...evidence}});
test("all four release groups cover workspace and six applications; no deployment authorization",()=>{
 const p=prepareRollbackPlan(sample());assert.equal(p.status,"REVIEW_ONLY");assert.equal(p.deploymentAuthorized,false);assert.equal(p.modules.filter(m=>m.selected).length,4);
 assert.equal(p.modules.flatMap(m=>m.apps).length,7);assert.match(p.preservation.database,/keep current/);
});
test("individual group includes shared repo apps and leaves all other groups unchanged",()=>{
 const x=sample();x.scope=["ptg"];const p=prepareRollbackPlan(x);
 assert.deepEqual(p.modules.filter(m=>m.selected).flatMap(m=>m.apps),["PTG","Data Desk","MegaPost"]);
 assert.equal(p.modules.filter(m=>m.mode==="unchanged").length,3);
});
test("stale branch or unexpected baseline fails closed",()=>{
 const x=sample();x.current.sales.observedHead="a".repeat(40);assert.throws(()=>prepareRollbackPlan(x),/head changed/);
 const y=sample();y.current.sales.baselineSha="b".repeat(40);assert.throws(()=>prepareRollbackPlan(y),/baseline mismatch/);
});
test("sequence must increase even if another module is unchanged",()=>{
 const x=sample();x.scope=["sales"];x.current.flyer.sequence=x.nextSequence;assert.throws(()=>prepareRollbackPlan(x),/sequence must exceed/);
});
test("missing backups and write reconciliation block review",()=>{
 const x=sample();delete x.evidence.verifiedFreshBackups;delete x.evidence.reconciledInFlightWrites;const p=prepareRollbackPlan(x);
 assert.equal(p.status,"HOLD");assert.equal(p.blockers.length,2);assert.equal(p.deploymentAuthorized,false);
});
test("raw legacy writer mode rejected and read-only fallback blocks operation",()=>{
 const x=sample();x.current.sales.mode="legacy";assert.throws(()=>prepareRollbackPlan(x),/Unsafe raw legacy/);
 const y=sample();y.current.sales.mode="read-only";const p=prepareRollbackPlan(y);assert.equal(p.status,"HOLD");assert.match(p.blockers[0],/writes must stay paused/);
});
test("compatible build pin required; unverified evidence cannot authorize",()=>{
 const x=sample();delete x.current.ptg.compatibilityCommit;assert.equal(prepareRollbackPlan(x).status,"HOLD");
 const y=sample();y.evidence.verifiedWriteSafety=true;assert.equal(prepareRollbackPlan(y).status,"HOLD");
 assert.equal(prepareRollbackPlan(sample()).deploymentAuthorized,false);
});
test("reject unknown, repeated, empty or missing module selection and incomplete inputs",()=>{
 for(const scope of [["foo"],["sales","sales"],[],undefined]){const x=sample();x.scope=scope;assert.throws(()=>prepareRollbackPlan(x),/module selection/);}
 const y=sample();delete y.current.flyer;assert.throws(()=>prepareRollbackPlan(y),/Missing or invalid/);
});
