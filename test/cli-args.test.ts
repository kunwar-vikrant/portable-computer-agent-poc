import assert from "node:assert/strict";
import test from "node:test";
import { normalizeUrlArgument } from "../src/cli-args.ts";

test("keeps a plain URL unchanged", () => {
  assert.equal(normalizeUrlArgument("https://en.wikipedia.org"), "https://en.wikipedia.org");
});

test("unwraps a Markdown URL copied from rich text", () => {
  assert.equal(
    normalizeUrlArgument("[https://en.wikipedia.org](https://en.wikipedia.org)"),
    "https://en.wikipedia.org",
  );
});

test("removes non-breaking spaces around copied URLs", () => {
  assert.equal(normalizeUrlArgument("\u00a0https://example.com\u00a0"), "https://example.com");
});

test("extracts a URL from a rich wrapper with zero-width characters", () => {
  assert.equal(
    normalizeUrlArgument("\u200b[Wikipedia](https://en.wikipedia.org)\u2060"),
    "https://en.wikipedia.org",
  );
});

test("extracts the destination from terminal hyperlink control text", () => {
  assert.equal(
    normalizeUrlArgument("prefix\u001b]8;;https://en.wikipedia.org\u0007Wikipedia\u001b]8;;\u0007"),
    "https://en.wikipedia.org",
  );
});
