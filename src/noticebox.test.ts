// The quote's line that names its case, and the only calls the bridge makes to noticebox.
import { describe, expect, it } from "vitest";
import { allowed, submissionOf } from "./noticebox.ts";

const NB = "https://noticebox.example";

describe("submissionOf", () => {
  it("finds the id in the first line", () => {
    expect(submissionOf(`Request from noticebox: ${NB}/forms/3dbruckner-order/submissions/01JX9\nmehr`, NB)).toEqual({ id: "01JX9" });
    expect(submissionOf(`Request from noticebox: ${NB}/forms/f/submissions/a%20b/`, `${NB}/`)).toEqual({ id: "a b" });
  });

  it.each([
    ["", "no_line"],
    ["Request from noticebox:", "no_line"],
    ["Request from noticebox: not a url", "no_line"],
    [`Request from noticebox: ${NB}/forms/f`, "no_line"],
    [`Request from noticebox: ${NB}/forms/f/submissions/1/files/2`, "no_line"],
    [`Notiz\nRequest from noticebox: ${NB}/forms/f/submissions/1`, "no_line"],
    ["Request from noticebox: https://noticebox.example.evil/forms/f/submissions/1", "other_host"],
    ["Request from noticebox: http://noticebox.example/forms/f/submissions/1", "other_host"],
  ])("%j is %s", (notes, why) => expect(submissionOf(notes, NB)).toBe(why));
});

describe("allowed", () => {
  it("reads one submission and moves it to angenommen, nothing else", () => {
    expect(allowed("GET", "/submissions/1", undefined)).toBe(true);
    expect(allowed("POST", "/submissions/1/decisions", { to: "angenommen", reason: "x" })).toBe(true);
    expect(allowed("POST", "/submissions/1/decisions", { to: "abgelehnt", reason: "x" })).toBe(false);
    expect(allowed("POST", "/submissions/1/decisions", { to: "angenommen", reason: "x", extra: 1 })).toBe(false);
    expect(allowed("POST", "/submissions/1/notes", { text: "x" })).toBe(false);
    expect(allowed("GET", "/submissions?open=true", undefined)).toBe(false);
    expect(allowed("DELETE", "/submissions/1", undefined)).toBe(false);
  });
});
