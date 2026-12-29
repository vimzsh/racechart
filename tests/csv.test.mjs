/*
 * src/core/csv.ts — CSV and number parsing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseCSV, parseNumber } from "../dist/core/csv.js";

test("csv: quotes, commas, CRLF, BOM", () => {
  const rows = parseCSV("\uFEFFdate,name,value\r\n2024,\"Smith, Inc\",\"1,200\"\r\n");
  assert.deepEqual(rows, [["date", "name", "value"], ["2024", "Smith, Inc", "1,200"]]);
  assert.equal(parseNumber('"1,200"'.slice(1, -1)), 1200);
  assert.equal(parseNumber(" $5.5 "), 5.5);
  assert.equal(parseNumber(""), null);
});
