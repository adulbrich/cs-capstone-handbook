import assert from "node:assert/strict";
import { test } from "node:test";
import { plainMarks } from "./redact-marks.mjs";

/** `text` as bytes, one per character, so "\x80" and up stay one byte. */
const bytes = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** `plainMarks` on `text`, its result as text again, or null. */
function plain(text) {
  const out = plainMarks(bytes(text));
  return out && String.fromCharCode(...out);
}

test("plainMarks drops marked content's properties and keeps its tag", () => {
  assert.equal(
    plain("/Span <</ActualText (Jo Ng) /MCID 2>> BDC (Xyzzy) Tj EMC"),
    "/Span BMC (Xyzzy) Tj EMC"
  );
  assert.equal(plain("/Figure<</Alt(Jo)>>BDC EMC"), "/Figure BMC EMC");
  assert.equal(plain("/OC /oc1 BDC 0 0 m EMC"), "/OC BMC 0 0 m EMC");
  assert.equal(plain("/X <</E (Jo)>> DP /Y /P1 DP"), "/X MP /Y MP");
  assert.equal(
    plain("/Span <</ActualText <FEFF004A006F> /Nested <</A [1 (b)]>>>> BDC"),
    "/Span BMC"
  );
});

test("plainMarks reads strings, comments, and inline images as data", () => {
  for (const kept of [
    "(/A <<>> BDC) Tj",
    "(a \\) /A /B BDC \\( (nested BDC)) Tj",
    "% /A /B BDC\n(x) Tj",
    "<2F41202F4220424443> Tj",
    "BI /W 2 /H 1 /BPC 8 /CS /G ID \x28/A /B BDC\xff EI Q",
    "/Span BMC (x) Tj EMC /Tag MP",
  ]) {
    const input = bytes(kept);
    assert.equal(plainMarks(input), input, kept);
  }
  assert.equal(
    plain("BI /W 1 /H 1 /BPC 8 /CS /G ID \x28\xff EI /A <</Alt (n)>> BDC EMC"),
    "BI /W 1 /H 1 /BPC 8 /CS /G ID \x28\xff EI /A BMC EMC"
  );
});

test("plainMarks changes no byte but the properties", () => {
  const before = "q (caf\xe9 \x80\x9f\xff) Tj 1 0 0 1 72.5 -3 cm\r\n";
  const after = "\n/P 7 0 [1 (b)] true null Q";
  assert.equal(
    plain(`${before}/Span <</Alt (\xe9\\(x)>> BDC${after}`),
    `${before}/Span BMC${after}`
  );
});

test("plainMarks gives null for a stream it cannot parse", () => {
  for (const broken of [
    "(unended Tj",
    "/A <</Alt (x) BDC",
    "[(a) Tj]",
    "(a)) Tj",
    "<4G> Tj",
    "/A >> BDC",
    "/A [1 >> BDC",
    "{ 1 }",
    "/A BDC",
    "(x) <</A 1>> BDC",
    "BI /W 1 ID",
    "BI /W 1 ID \x00\x01",
    "BI /W 1 Q ID x EI",
    "/W 1 ID x EI",
  ]) {
    assert.equal(plainMarks(bytes(broken)), null, broken);
  }
});
