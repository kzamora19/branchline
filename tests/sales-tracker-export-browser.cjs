const { chromium } = require('playwright');
const fs=require('node:fs'),assert=require('node:assert/strict');
(async()=>{
const origin=process.env.BRANCHLINE_BROWSER_TEST_ORIGIN || 'http://127.0.0.1:4173';
const browser=await chromium.launch({headless:true});
try {
const ctx=await browser.newContext({acceptDownloads:true,serviceWorkers:'block',viewport:{width:1366,height:768}});
await ctx.route('**/*',r=>{let u=new URL(r.request().url()); if(u.origin!==origin)return r.abort();if(u.pathname.endsWith('/supabase-config.js'))return r.fulfill({contentType:'application/javascript',body:'window.BRANCHLINE_SUPABASE_CONFIG=Object.freeze({labMode:true});'});return r.continue()});
const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>{errors.push(d.message()); d.dismiss()});
await page.goto(origin+'/branchline/',{waitUntil:'domcontentloaded'});
await page.locator('#demo-role').waitFor({timeout:30000});
let files=0,rows=0,persistence=0;
for(const viewport of [{width:1366,height:768},{width:390,height:844}]){
 await page.setViewportSize(viewport);
 for(const [role,views] of [['admin',['overview','analytics','products','customers','inventory','targets']],['manager',['overview','analytics','inventory']],['ps',['overview','analytics','inventory']],['ae',['overview','analytics']],['inventory_controller',['inventory']],['stock_custodian',['inventory']],['district_manager',['overview','analytics']]]){
  const labels={admin:'Administrator',manager:'Branch Manager',ps:'Product Specialist',ae:'Account Executive',inventory_controller:'Inventory Controller',stock_custodian:'Stock Custodian',district_manager:'District Manager'};
  if(await page.locator('#demo-role').inputValue()!==role) await page.locator('#demo-role').selectOption(role);
  await page.waitForFunction(label=>document.querySelector('.connected-heading .eyebrow')?.textContent===label.toUpperCase(),labels[role]);
  await page.locator('#live-results').waitFor({state:'attached'});
  for(const name of views){
   const nav=page.locator('#connected-nav [data-live-page="'+name+'"]');await nav.evaluate(b=>b.click());await page.locator('#connected-nav [data-live-page="'+name+'"][aria-current=page]').waitFor({state:'attached'});await page.locator('#live-results').waitFor({state:'attached'});
   const toggle=page.locator('#live-results .section-toggle:visible').first();
   if(await toggle.count()){const key=await toggle.evaluate(x=>x.closest('.connected-panel').dataset.collapsibleSection);const before=await toggle.getAttribute('aria-expanded');await toggle.click();assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),before==='true'?'closed':'open');await toggle.click();persistence++}
   let b=page.locator('#live-results [data-export-table]:visible').first();
   if(!await b.count()){const topics=page.locator('#live-results .report-topics > .topic-buttons > button:visible');for(let i=0;i<await topics.count();i++){await topics.nth(i).click();if(await b.count())break}}
   if(!await b.count()){console.log('NO TABLE EXPORT',role,name,viewport.width);continue}
   await b.scrollIntoViewIfNeeded();await b.click();const csv=page.locator('#branchline-export-formats [value=csv]');await csv.waitFor({timeout:4000});const down=page.waitForEvent('download',{timeout:10000});await csv.click();let dl=await down;assert.match(dl.suggestedFilename(),/\.csv$/);let path=await dl.path(),data=fs.readFileSync(path,'utf8');assert.ok(data.trim().length>0);assert.ok(data.includes(','), 'Expected CSV columns');files++;rows+=data.split(/\r?\n/).filter(Boolean).length;await dl.delete();console.log('PASS',role,name,viewport.width);
  }
 }
}
assert.ok(files>=16,'Expected CSV coverage across role views');assert.ok(persistence>=16,'Expected section preference coverage');assert.deepEqual(errors,[]);console.log(JSON.stringify({files,rows,persistence,errors:errors.length}));
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
