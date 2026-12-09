/* Public Branchline application directory: navigation only.
 * Opening an app never forwards the Branchline access token or password.
 * Each destination enforces its own account/role permissions. */
(() => {
  "use strict";
  const list = [
    {
      id: "sales-tracker",
      name: "Sales Tracker",
      monogram: "ST",
      description: "Sales entry, team performance, targets, analytics and inventory.",
      access: "Your current Branchline workspace",
      kind: "workspace",
      url: "",
    },
    {
      id: "price-tag-generator",
      name: "Branchline",
      monogram: "PT",
      description: "Find products, review selling prices, prepare and print price tags.",
      access: "Existing Branchline account permissions apply",
      kind: "external",
      url: "https://kzamora19.github.io/first-megasaver-ptg/",
    },
    {
      id: "megaframe-studio",
      name: "MegaFrame Studio",
      monogram: "MF",
      description: "Edit photos, build personalized frames and export print-ready layouts.",
      access: "Requires active Branchline Team Leader, Branch Admin or System Admin access",
      kind: "external",
      url: "https://kzamora19.github.io/first-megasaver-ptg/studios/?studio=megaframe", // PTG authorization; editor is never public
    },
    {
      id: "flyer-studio",
      name: "MegaFlyer Studio",
      monogram: "FS",
      description: "Create promotional flyers, manage product bundles and export PDF artwork.",
      access: "Requires active Branchline Team Leader, Branch Admin or System Admin access",
      kind: "external",
      url: "https://kzamora19.github.io/first-megasaver-ptg/studios/?studio=flyer", // PTG authorization; editor is never public
    },
    {id:"megapost-studio",name:"MegaPost Studio",monogram:"MP",description:"Create product advertisements and social media posts from approved promotions.",access:"Requires active Branchline Team Leader, Branch Admin or System Admin access",kind:"external",url:"https://kzamora19.github.io/first-megasaver-ptg/studios/megapost/"},
  ];
  for (const app of list) {
    if (app.kind === "external") {
      const target = new URL(app.url);
      const knownStudio = app.id === "megaframe-studio" ? "megaframe" :
        app.id === "flyer-studio" ? "flyer" : "";
      const query = knownStudio ? "?studio=" + knownStudio : "";
      if (target.protocol !== "https:" || target.origin !== "https://kzamora19.github.io" ||
          target.username || target.password || target.hash || target.search !== query ||
          (knownStudio && target.pathname !== "/first-megasaver-ptg/studios/") || (app.id==="megapost-studio" && target.pathname!=="/first-megasaver-ptg/studios/megapost/"))
        throw new Error("Unrecognized Branchline application URL.");
    }
    Object.freeze(app);
  }
  window.BranchlineApplications = Object.freeze({ list: Object.freeze(list) });
})();
