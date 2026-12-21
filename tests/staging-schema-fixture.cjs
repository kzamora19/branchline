"use strict";

// This is an optional, local-only schema snapshot, not a historical migration.
// The default test path continues to require the original migration chain.
const fs = require("node:fs");
const { createHash } = require("node:crypto");

const expected = "98677f5ed4d36ecfed6955ac39551dfc5fc88ebef62b8d2a42a7c949d894156e";
function stagingBaseline() {
  const file = process.env.BRANCHLINE_TEST_SCHEMA_BASELINE;
  if (!file) return null;
  const bytes = fs.readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== expected) {
    throw new Error("The local staging schema baseline does not match the verified snapshot.");
  }
  return bytes.toString("utf8").replace(/\r\n/g, "\n");
}

function functionDefinition(sql, name) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  const end = sql.indexOf("$function$\n;", start);
  if (start < 0 || end < 0) throw new Error(`Missing baseline function: ${name}`);
  return sql.slice(start, end + "$function$\n;".length);
}

module.exports = { stagingBaseline, functionDefinition };
