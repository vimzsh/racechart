/*
 * src/core/dates.ts — date parsing, granularity inference and labels.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseDate, inferGranularity, dateLabel, epochDays } from "../dist/core/dates.js";

test("dates: all accepted formats", () => {
  assert.equal(parseDate("2024"), epochDays(2024));
  assert.equal(parseDate("2024-08"), epochDays(2024, 7));
  assert.equal(parseDate("2024-08-07"), epochDays(2024, 7, 7));
  assert.equal(parseDate("Aug 2024"), epochDays(2024, 7));
  assert.equal(parseDate("August 2024"), epochDays(2024, 7));
  assert.equal(parseDate("Q3 2024"), epochDays(2024, 6));
  assert.equal(parseDate("2024-Q3"), epochDays(2024, 6));
  assert.throws(() => parseDate("Foo 2024"));
  assert.throws(() => parseDate("2024-13"));
  assert.equal(dateLabel(epochDays(2025, 10), "month"), "Nov 2025");
  assert.equal(dateLabel(epochDays(2025, 7, 7), "day"), "Aug 7, 2025");
});

test("dates: granularity inference", () => {
  assert.equal(inferGranularity([epochDays(2020), epochDays(2021), epochDays(2022)]), "year");
  assert.equal(inferGranularity([epochDays(2024, 0), epochDays(2024, 1), epochDays(2024, 2)]), "month");
  assert.equal(inferGranularity([epochDays(2024, 0, 1), epochDays(2024, 0, 2)]), "day");
});

test("dates: impossible calendar dates are rejected", () => {
  assert.throws(() => parseDate("2024-13-01"));
  assert.throws(() => parseDate("2024-02-30"));
  assert.equal(parseDate("2024-02-29"), parseDate("2024-03-01") - 1); // leap year ok
});
