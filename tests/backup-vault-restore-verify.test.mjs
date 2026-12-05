import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {verifyLocalRestore} from "../scripts/backup-vault-restore-verify.mjs";

const payload={
 "data.sql":'SET session_replication_role = replica;\nCOPY "public"."sales" ("id", "total") FROM stdin;\n1\t10.50\n2\t\\N\n\\.\nCOPY "storage"."objects" ("id") FROM stdin;\n\\.\nCOPY "auth"."users" ("id") FROM stdin;\nu1\n\\.\nSELECT pg_catalog.setval(\'"public"."sales_id_seq"\', 2, true);\n',
 "auth-data.sql":"COPY auth.users (id) FROM stdin;\nu1\n\\.\nCOPY auth.schema_migrations (version) FROM stdin;\n1\n\\.\n",
 "schema.sql":'CREATE TABLE IF NOT EXISTS "public"."sales" (\n    "id" bigint\n);\nCREATE OR REPLACE FUNCTION "public"."guard"() RETURNS trigger\n    LANGUAGE plpgsql AS $$begin return new; end$$;\nALTER TABLE ONLY "public"."sales"\n    ADD CONSTRAINT "sales_pkey" PRIMARY KEY ("id");\nCREATE OR REPLACE TRIGGER "sales_guard" BEFORE UPDATE ON "public"."sales" FOR EACH ROW EXECUTE FUNCTION "public"."guard"();\nCREATE POLICY "sales_read" ON "public"."sales" FOR SELECT USING (true);\nALTER TABLE "public"."sales" ENABLE ROW LEVEL SECURITY;\n',
 "capture.json":JSON.stringify({captureKind:"full",buckets:[],objects:[]})
};
const catalog={tables:["public.sales"],policies:["public.sales:sales_read"],triggers:["public.sales:sales_guard"],functions:["public.guard"],constraints:["public.sales:sales_pkey"],indexes:[],rowLevelSecurity:["public.sales"]};

function fakeDatabase({salesRows="2\t\\N\r\n1\t10.50\r\n",sequence="2|true",safeguards=catalog}={}){
 return command=>{
  if(command.includes('FROM "public"."sales"'))return salesRows;
  if(command.includes('FROM "auth"."users"'))return "u1\r\n";
  if(command.includes("last_value"))return sequence+"\n";
  if(command.includes("storage.buckets"))return JSON.stringify({buckets:0,objects:0});
  if(command.includes("pg_policies"))return JSON.stringify(safeguards);
  throw Error("unexpected query "+command);
 };
}

async function withPayload(run){
 const root=await mkdtemp(join(tmpdir(),"bv-verify-"));
 try{
  for(const [name,text] of Object.entries(payload))await writeFile(join(root,name),text);
  await run(root);
 }finally{await rm(root,{recursive:true,force:true});}
}

test("restore verification matches reordered CRLF rows, sequences and safeguards",async()=>withPayload(async root=>{
 const report=await verifyLocalRestore({payloadDirectory:root,query:fakeDatabase()});
 assert.equal(report.status,"DATABASE_AUTH_STORAGE_MATCH");
 assert.equal(report.databaseRestoreVerified,true);
 assert.deepEqual(report.tables.map(row=>row.table),["public.sales","auth.users"]);
 assert.equal(report.summary.rowsCompared,3);
}));

test("restore verification reports changed rows, sequences and missing safeguards",async()=>withPayload(async root=>{
 const report=await verifyLocalRestore({payloadDirectory:root,query:fakeDatabase({salesRows:"1\t10.51\n2\t\\N\n",sequence:"1|true",safeguards:{...catalog,triggers:[],constraints:[]}})});
 assert.equal(report.status,"RESTORE_MISMATCH");
 assert.equal(report.databaseRestoreVerified,false);
 assert.deepEqual(report.summary.mismatchedTables,["public.sales"]);
 assert.deepEqual(report.summary.mismatchedSequences,["public.sales_id_seq"]);
 assert.deepEqual(report.missingSafeguards,{triggers:["public.sales:sales_guard"],constraints:["public.sales:sales_pkey"]});
}));
