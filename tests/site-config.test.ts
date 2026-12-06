import assert from "node:assert/strict";
import test from "node:test";
import { normalizedOrigin } from "../lib/site-config";

test("uses the confirmed hosted public origin when unconfigured", () => assert.equal(normalizedOrigin(undefined), "https://recomvia-ai-visibility.omarghazi85.chatgpt.site"));
test("canonical metadata uses the configured origin without path suffixes", () => assert.equal(normalizedOrigin("https://recomvia.example/path"), "https://recomvia.example"));
test("does not emit credentials or invalid schemes into metadata", () => {
  for (const value of ["javascript:alert(1)", "https://user:password@example.com", "ftp://localhost"]) {
    assert.equal(normalizedOrigin(value), "https://recomvia-ai-visibility.omarghazi85.chatgpt.site");
  }
});

test("canonical origin uses the first valid configured value in priority order", () => {
  const primary = "https://primary.example/path";
  const secondary = "https://secondary.example/path";
  const tertiary = "https://tertiary.example/path";
  assert.equal(normalizedOrigin(primary, secondary, tertiary), "https://primary.example");
  assert.equal(normalizedOrigin(undefined, secondary, tertiary), "https://secondary.example");
  assert.equal(normalizedOrigin("", undefined, tertiary), "https://tertiary.example");
  for (const invalid of ["not a URL", "javascript:alert(1)", "https://user:password@example.com", "http://public.example"]) {
    assert.equal(normalizedOrigin(invalid, secondary, tertiary), "https://secondary.example");
    assert.equal(normalizedOrigin(invalid, invalid, tertiary), "https://tertiary.example");
  }
  assert.equal(normalizedOrigin("http://localhost:3000/path", secondary), "http://localhost:3000");
  assert.equal(normalizedOrigin("bad", "ftp://example.com", undefined), normalizedOrigin(undefined));
});
