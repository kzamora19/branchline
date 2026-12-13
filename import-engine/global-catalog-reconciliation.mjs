// Pure migration planner. No network, no writes, no deletion of source
// barcodes. Preserve distinct source records for review and rollback.
export function canonicalBarcode(value) {
 const code=String(value??"").trim();
 return /^\d{1,7}$/.test(code)?code.padStart(8,"0"):code;
}
const clean=v=>String(v??"").trim().replace(/\s+/g," ");
const classification=v=>/^(?:UNCLASSIFIED|UNKNOWN|N\/A)$/i.test(clean(v))?"":clean(v);
const normalized=v=>clean(v).toUpperCase();
function field(records,key,cleaner=clean){
 const values=records.map(r=>cleaner(r[key])).filter(Boolean);
 const variants=new Set(values.map(normalized));
 return {value:values[0]??null,conflict:variants.size>1};
}
export function planGlobalCatalog({sales=[],ptg=[],srps=[]}){
 const products=new Map(),register=new Map(),review=[],rows=[];
 for(const [source,input] of [["sales",sales],["ptg",ptg]]){
  for(const row of input){
   const barcode=canonicalBarcode(row.barcode);
   if(!barcode){review.push({source,reason:"Missing barcode"});continue;}
   const record={...row,description:row.model_description??row.description,source};
   const group=products.get(barcode)??[];
   group.push(record);products.set(barcode,group);
  }
 }
 for(const row of srps){
  const key=canonicalBarcode(row.barcode);
  if(!key)continue;
  const group=register.get(key)??[];
  group.push(row);register.set(key,group);
 }
 for(const [barcode,group] of products){
  const description=field(group,"description"),brand=field(group,"brand",classification),category=field(group,"category",classification),subcategory=field(group,"sub_category",classification);
  const conflicts=[];
  if(!description.value||description.conflict)conflicts.push("description");
  if(brand.conflict)conflicts.push("brand");
  if(category.conflict)conflicts.push("category");
  if(subcategory.conflict)conflicts.push("subcategory");
  const references=register.get(barcode)??[];
  if(references.some(r=>normalized(r.model_description??r.description)!==normalized(description.value)))conflicts.push("SRP identity");
  const raw=[...group.map(r=>r.srp),...references.map(r=>r.srp)].filter(v=>v!=null&&String(v).trim()!=="");
  if(raw.some(v=>!Number.isFinite(Number(v))||Number(v)<0))conflicts.push("invalid SRP");
  const prices=[...new Set(raw.map(Number))];
  if(prices.length>1)conflicts.push("SRP");
  if(conflicts.length){
   review.push({barcode,fields:conflicts,sourceRows:group.length,referenceRows:references.length, candidates:group.map(({source,barcode,description,brand,category,sub_category,srp})=>({source,barcode,description,brand,category,sub_category,srp})), srpCandidates:references.map(({barcode,model_description,description,srp})=>({barcode,description:model_description??description,srp}))});
   continue;
  }
  rows.push({barcode,description:description.value,brand:brand.value,category:category.value,sub_category:subcategory.value,srp:prices[0]??null});
 }
 return {rows,review};
}

// Explicit, evidence-backed resolutions only. A resolution is bound to the
// exact source snapshot; changed source data must be reviewed again.
export function conflictFingerprint(entry){
 const stable=rows=>rows.map(row=>JSON.stringify(Object.keys(row).sort().map(key=>[key,row[key]??null]))).sort();
 return JSON.stringify([entry.barcode,[...entry.fields].sort(),stable(entry.candidates),stable(entry.srpCandidates)]);
}
export function applyCatalogResolutions(plan,resolutions=[]){
 const rows=[...plan.rows],review=[],resolved=[];
 const byBarcode=new Map();
 for(const decision of resolutions){
  if(byBarcode.has(decision.barcode))throw new Error("Duplicate resolution: "+decision.barcode);
  byBarcode.set(decision.barcode,decision);
 }
 for(const entry of plan.review){
  const decision=byBarcode.get(entry.barcode);
  if(!decision||!entry.candidates||decision.fingerprint!==conflictFingerprint(entry)||!clean(decision.evidence)){
   review.push(entry);continue;
  }
  const selected=decision.product;
  if(!selected||canonicalBarcode(selected.barcode)!==entry.barcode||!clean(selected.description)
    ||(selected.srp!=null&&(typeof selected.srp!=="number"||!Number.isFinite(selected.srp)||selected.srp<0))){
   review.push(entry);continue;
  }
  rows.push({barcode:entry.barcode,description:clean(selected.description),brand:classification(selected.brand)||null,
   category:classification(selected.category)||null,sub_category:classification(selected.sub_category)||null,srp:selected.srp??null});
  resolved.push({entry,decision});
 }
 return {rows,review,resolved};
}

// Keep conflicting records searchable at their original destination. These
// entries never become shared writes, even when only the price differs.
export function planCatalogCutover(input, resolutions = []) {
  const plan = applyCatalogResolutions(planGlobalCatalog(input), resolutions);
  const retained = [];
  const blocked = [];
  for (const entry of plan.review) {
    if (!entry.barcode || !entry.candidates?.length) {
      blocked.push(entry);
      continue;
    }
    retained.push({
      barcode: entry.barcode,
      fields: entry.fields,
      fingerprint: conflictFingerprint(entry),
      sales: entry.candidates.filter(row => row.source === "sales"),
      ptg: entry.candidates.filter(row => row.source === "ptg"),
      standardPrices: entry.srpCandidates
    });
  }
  return { shared: plan.rows, retained, blocked, resolved: plan.resolved };
}
