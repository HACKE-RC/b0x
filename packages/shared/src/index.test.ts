import { describe, expect, it } from "vitest";
import { getSandboxTemplate, joinApiPath, parseJsonObject, safeName, SANDBOX_TEMPLATES } from "./index";

describe("shared helpers", () => {
  it("normalizes safe names", () => {
    expect(safeName("hello world!.txt")).toBe("hello-world-.txt");
    expect(safeName("")).toBe("item");
  });

  it("parses object JSON defensively", () => {
    expect(parseJsonObject("{\"a\":1}")).toEqual({ a: 1 });
    expect(parseJsonObject("[1,2]")).toEqual({});
    expect(parseJsonObject(null)).toEqual({});
  });

  it("joins API paths without duplicate slashes", () => {
    expect(joinApiPath("/api/", "/sandboxes/", "sbx_1")).toBe("/api/sandboxes/sbx_1");
  });

  it("ships useful sandbox templates", () => {
    expect(SANDBOX_TEMPLATES.map((template) => template.id)).toContain("browser-agent");
    expect(getSandboxTemplate("node").starterFiles.some((file) => file.path.endsWith("package.json"))).toBe(true);
    expect(getSandboxTemplate("missing").id).toBe("blank");
  });
});
