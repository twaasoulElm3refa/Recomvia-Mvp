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

test("malformed absolute URL syntax cannot override a valid canonical origin", () => {
  const fallback = "https://correct.example";
  for (const invalid of [
    "https:wrong.example",
    "https:/wrong.example",
    "https:///wrong.example",
    "https:////wrong.example",
    "https:\\wrong.example",
    "https://wrong.example\\path",
    "https://wr\tong.example",
    "https://wr\nong.example",
    "https://wr\rong.example",
  ]) {
    assert.equal(normalizedOrigin(invalid, fallback), fallback, JSON.stringify(invalid));
    assert.equal(normalizedOrigin(invalid), normalizedOrigin(undefined), JSON.stringify(invalid));
  }
});

test("explicit absolute origins still accept ports, paths and development URLs", () => {
  assert.equal(normalizedOrigin(" HTTPS://Example.COM:8443/path?x=1#section "), "https://example.com:8443");
  assert.equal(normalizedOrigin("http://localhost:3000/path"), "http://localhost:3000");
  assert.equal(normalizedOrigin("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
  assert.equal(normalizedOrigin("https://[2001:db8::1]:8443/path"), "https://[2001:db8::1]:8443");
});

test("plain HTTP is limited to explicit development host spellings", () => {
  const fallback = "https://correct.example";
  for (const invalid of [
    "http://127.1:3000",
    "http://2130706433",
    "http://0x7f000001",
    "http://0177.0.0.1",
    "http://%31%32%37.0.0.1",
    "http://%6cocalhost",
    "http://localhost.example",
  ]) {
    assert.equal(normalizedOrigin(invalid, fallback), fallback, invalid);
    assert.equal(normalizedOrigin(invalid), normalizedOrigin(undefined), invalid);
  }
  assert.equal(normalizedOrigin("HTTP://LOCALHOST:3000/path", fallback), "http://localhost:3000");
  assert.equal(normalizedOrigin("http://127.0.0.1:8787/path", fallback), "http://127.0.0.1:8787");
  assert.equal(normalizedOrigin("https://example.com/path", fallback), "https://example.com");
});

test("ambiguous authority syntax cannot override the canonical deployment origin", () => {
  const fallback = "https://correct.example";
  for (const invalid of [
    "https://@wrong.example/path",
    "https://:@wrong.example",
    "https://%77rong.example",
    "https://wrong%2eexample",
    "https://%31%32%37.0.0.1",
  ]) {
    assert.equal(normalizedOrigin(invalid, fallback), fallback, invalid);
    assert.equal(normalizedOrigin(invalid), normalizedOrigin(undefined), invalid);
  }
  assert.equal(normalizedOrigin("https://example.com/path%20name?q=@example#%20", fallback), "https://example.com");
  assert.equal(normalizedOrigin("https://[2001:db8::1]:8443/path", fallback), "https://[2001:db8::1]:8443");
  assert.equal(normalizedOrigin("https://مثال.example/path", fallback), "https://xn--mgbh0fb.example");
});

test("raw control characters cannot silently select a malformed canonical origin", () => {
  const fallback = "https://correct.example";
  for (const control of ["\u0000", "\u0001", "\u000b", "\u000c", "\u001f", "\u007f", "\u0085", "\u009f"]) {
    for (const invalid of [control + "https://wrong.example", "https://wrong.example" + control, "https://wrong.example/path" + control]) {
      assert.equal(normalizedOrigin(invalid, fallback), fallback, JSON.stringify(invalid));
      assert.equal(normalizedOrigin(invalid), normalizedOrigin(undefined), JSON.stringify(invalid));
    }
  }
  assert.equal(normalizedOrigin(" https://example.com/path%20name ", fallback), "https://example.com");
  assert.equal(normalizedOrigin("https://مثال.example/مسار", fallback), "https://xn--mgbh0fb.example");
});
