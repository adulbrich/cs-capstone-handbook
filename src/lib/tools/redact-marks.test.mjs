import assert from "node:assert/strict";
import { test } from "node:test";
import {
  concatBytes,
  mayHoldMarks,
  mayShowText,
  plainMarks,
} from "./redact-marks.mjs";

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
    "BI /W 2 /H 1 /BPC 8 /CS /G ID \x28\xff EI (x) Tj",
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

test("plainMarks ends an inline image where its entries say, as MuPDF reads it", () => {
  const marked = " /A <</Alt (n)>> BDC EMC";
  for (const image of [
    "BI /W 4 /H 1 /BPC 8 /CS /G ID  EI% EI",
    "BI /W 8 /H 1 /BPC 8 /CS /G ID \x10\x20EI)\x30\x40\x50 EI",
    "BI /W 2 /H 1 /BPC 8 /CS /G ID ABEI",
    "BI /Width 1 /Height 2 /BitsPerComponent 8 /ColorSpace /RGB ID EI) EIEI",
    "BI /W 9 /H 2 /IM true ID \x20EI) EI",
    "BI /W 2 /H 1 /CS [/I /RGB 1 <00>] /BPC 8 ID ) EI",
    "BI /W 1 /H 1 /BPC 8 /CS /G /F /A85 ID 9 EI)a~>EI",
    "BI /W 1 /H 1 /BPC 8 /CS /G /F /A85 ID 9~ EI",
    "BI /W 1 /H 1 /BPC 8 /CS /G /F [/AHx /Fl] ID 4E 1>EI",
  ]) {
    assert.equal(plain(`${image}${marked}`), `${image} /A BMC EMC`, image);
  }
});

test("mayHoldMarks finds BDC or DP standing alone, never as a name or inside a word", () => {
  for (const held of ["/A <</B 1>> BDC", "<</A 1>>BDC", "x)DP(", "BDC"]) {
    assert.ok(mayHoldMarks(bytes(held)), held);
  }
  for (const clean of ["/BDC /DP", "xBDC DPx", "(BDCs) BMC EMC", ""]) {
    assert.ok(!mayHoldMarks(bytes(clean)), clean);
  }
});

test("mayShowText finds a text operator standing alone", () => {
  for (const shown of ["(a) Tj", "[(a) 2 (b)]TJ", "(a)'", '1 2 (a)"']) {
    assert.ok(mayShowText(bytes(shown)), shown);
  }
  for (const clean of ["0 0 m 1 1 l S", "/Tj gs", "(don't) BMC", ""]) {
    assert.ok(!mayShowText(bytes(clean)), clean);
  }
});

test("concatBytes joins byte arrays in order", () => {
  assert.deepEqual(
    concatBytes([Uint8Array.of(1, 2), new Uint8Array(0), Uint8Array.of(3)]),
    Uint8Array.of(1, 2, 3)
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
    "BI /W 9 /H 1 /BPC 8 /CS /G ID AB EI",
    "BI /W 1 /H 1 /F /A85 ID 9 EI",
    "BI /W 12 /H 1 /BPC 8 /CS /G ID \x28/A /B BDC \xff EI Q",
    "BI /W 1 /H 1 /BPC 8 /CS /G ID \xff EI (/A /B BDC) Tj",
    "BI /W 1 /H 1 /BPC 8 /CS /G ID \xff EI % /A /B DP",
  ]) {
    assert.equal(plainMarks(bytes(broken)), null, broken);
  }
});
