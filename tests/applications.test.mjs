import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const path = file => new URL("../" + file, import.meta.url);
const catalogSource = readFileSync(path("branchline-applications.js"), "utf8");
const authSource = readFileSync(path("auth-app.js"), "utf8");
const html = readFileSync(path("index.html"), "utf8");
const styles = readFileSync(path("styles.css"), "utf8");
const serviceWorker = readFileSync(path("sw.js"), "utf8");
const localWindow = {};
new Function("window", "URL", catalogSource)(localWindow, URL);
const apps = localWindow.BranchlineApplications.list;

test("catalog contains all five expected applications with no duplication", () => {
  assert.deepEqual(apps.map(app => app.id), [
    "sales-tracker", "price-tag-generator", "megaframe-studio", "flyer-studio", "megapost-studio"
  ]);
  assert.equal(apps[0].kind, "workspace");
  assert.equal(apps[0].url, "");
  assert.equal(Object.isFrozen(apps), true);
  assert.equal(apps.every(app => Object.isFrozen(app)), true);
});

test("external apps open verified HTTPS domains without credentials or OAuth state", () => {
  assert.deepEqual(apps.slice(1).map(app => new URL(app.url).origin), [
    "https://kzamora19.github.io",
    "https://kzamora19.github.io",
    "https://kzamora19.github.io",
    "https://kzamora19.github.io"
  ]);
  for (const app of apps.slice(1)) {
    assert.equal(app.kind, "external");
    const url = new URL(app.url);
    assert.equal(url.protocol, "https:");
    assert.equal(url.username, "");
    assert.equal(url.password, "");
    const expectedStudio = app.id === "megaframe-studio" ? "megaframe" :
      app.id === "flyer-studio" ? "flyer" : "";
    assert.equal(url.search, expectedStudio ? "?studio=" + expectedStudio : "");
    if (expectedStudio) assert.equal(url.pathname, "/first-megasaver-ptg/studios/");
    if(app.id==="megapost-studio")assert.equal(url.pathname,"/first-megasaver-ptg/studios/megapost/");
    assert.equal(url.hash, "");
  }
});

test("Sales Tracker roles use their own navigation without an Applications page", () => {
  const a = authSource.indexOf("  const salesStaffPages =");
  const b = authSource.indexOf("  const PAGE_SIZE =", a);
  assert.ok(a >= 0 && b > a, "Navigation configuration exists");
  const pages = new Function(authSource.slice(a,b) + "\nreturn rolePages;")();
  for (const role of ["ps","ae","manager","district_manager","admin","inventory_controller","stock_custodian"]) {
    assert.ok(Array.isArray(pages[role]), "Role entry: " + role);
    assert.ok(!pages[role].includes("apps"), "Duplicate app page omitted for " + role);
  }
  assert.deepEqual(pages.ae, pages.ps, "AE has exactly PS navigation");
  assert.doesNotMatch(authSource, /renderApplicationsPage/);
});

test("new app script loads before workspace, and current shell assets are available offline", () => {
  const hubTag = html.match(/<script src="(branchline-applications\.js(?:\?[^"]+)?)"><\/script>/);
  const appTag = html.match(/<script src="(auth-app\.js(?:\?[^"]+)?)"><\/script>/);
  const styleTag = html.match(/<link rel="stylesheet" href="(styles\.css(?:\?[^"]+)?)">/);
  assert.ok(hubTag && appTag && styleTag, "Versioned hub, app and stylesheet assets must exist");
  assert.ok(html.indexOf(hubTag[0]) < html.indexOf(appTag[0]), "Hub must load before workspace");
  assert.match(serviceWorker, /branchline-shell-v\d+/);
  for (const resource of [hubTag[1], appTag[1], styleTag[1]]) {
    assert.ok(serviceWorker.includes('"' + "./" + resource + '"'), resource + " must be cached for PWA offline use");
  }
  const chooser = readFileSync(path("apps/index.html"), "utf8");
  const pwaManifest = JSON.parse(readFileSync(path("manifest.webmanifest"), "utf8"));
  assert.equal(pwaManifest.start_url, "./apps/");
  assert.match(chooser, /Welcome to Branchline Workspace/);
  for (const app of apps) assert.ok(chooser.includes('data-app="' + app.id + '"'), "Launcher card: " + app.id);
  assert.match(chooser, /\\?studio=megaframe/);
  assert.match(chooser, /\\?studio=flyer/);
  assert.ok(serviceWorker.includes('"./apps/"'));
  assert.ok(serviceWorker.includes('"./apps/index.html"'));
  assert.ok(!styles.includes(".branchline-app-grid"));
  assert.doesNotThrow(() => new Function(authSource));
  assert.doesNotThrow(() => new Function(catalogSource));
});

test("PS assist drilldown values are accessible, unboxed blue underlined text buttons", () => {
  const style = styles.match(/\.traffic-table-wrap \.traffic-assist-link\s*\{([^}]+)\}/)?.[1];
  assert.ok(style, "PS assistance link styling must exist");
  assert.match(style, /border:\s*0\s*;/);
  assert.match(style, /background:\s*transparent\s*;/);
  assert.match(style, /padding:\s*0\s*;/);
  assert.match(style, /color:\s*var\(--blue\)\s*;/);
  assert.match(style, /text-decoration:\s*underline\s*;/);
  assert.match(styles, /\.traffic-table-wrap \.traffic-assist-link:focus-visible/);
  assert.match(authSource, /<button type="button" class="traffic-assist-link"/);
  assert.match(authSource, /data-review-ps-day/);
  assert.match(authSource, /data-ps-review-person/);
});
