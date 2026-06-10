import { describe, expect, it } from "vitest";
import { parseApiKey, requireScope } from "./auth";
import { HttpError } from "./http";

describe("parseApiKey", () => {
  it("extracts the persisted key id", () => {
    expect(parseApiKey("b0x_key_abc123_sec_xyz789")).toEqual({ id: "key_abc123" });
  });

  it("rejects invalid keys", () => {
    expect(parseApiKey("nope")).toBeNull();
  });

  it("enforces scoped API permissions", () => {
    expect(() => requireScope({ kind: "api-key", id: "key_1", scopes: ["sandboxes:*"] }, "sandboxes:exec")).not.toThrow();
    expect(() => requireScope({ kind: "api-key", id: "key_1", scopes: ["*"] }, "browser:write")).not.toThrow();
    expect(() => requireScope({ kind: "api-key", id: "key_1", scopes: ["files:read"] }, "files:write")).toThrow(HttpError);
  });
});
