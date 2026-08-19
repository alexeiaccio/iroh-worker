// Origin allowlist (W5) — pure logic unit tests.
import { describe, expect, it } from "vitest";
import { isAllowedOrigin } from "../src/origin";

describe("isAllowedOrigin", () => {
  it("accepts native clients without an Origin header", () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin("")).toBe(true);
  });

  it("accepts the apex and any subdomain of accio.blue", () => {
    expect(isAllowedOrigin("https://accio.blue")).toBe(true);
    expect(isAllowedOrigin("https://app.accio.blue")).toBe(true);
    expect(isAllowedOrigin("https://relay0.iroh.accio.blue")).toBe(true);
    expect(isAllowedOrigin("http://deep.sub.accio.blue:8787")).toBe(true);
    expect(isAllowedOrigin("wss://relay0.iroh.accio.blue")).toBe(true);
  });

  it("accepts loopback dev origins", () => {
    expect(isAllowedOrigin("http://localhost:8080")).toBe(true);
    expect(isAllowedOrigin("http://localhost")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:8080")).toBe(true);
    expect(isAllowedOrigin("http://0.0.0.0:8080")).toBe(true);
    expect(isAllowedOrigin("http://[::1]:8080")).toBe(true);
  });

  it("rejects foreign and lookalike origins", () => {
    expect(isAllowedOrigin("https://example.com")).toBe(false);
    expect(isAllowedOrigin("https://accio.blue.evil.com")).toBe(false);
    expect(isAllowedOrigin("https://notaccio.blue")).toBe(false);
    expect(isAllowedOrigin("https://xaccio.blue")).toBe(false);
    expect(isAllowedOrigin("http://localhost.evil.com")).toBe(false);
    expect(isAllowedOrigin("https://iroh.link")).toBe(false);
  });

  it("rejects the literal null origin and garbage", () => {
    expect(isAllowedOrigin("null")).toBe(false);
    expect(isAllowedOrigin("https://")).toBe(false);
    expect(isAllowedOrigin("not a url")).toBe(false);
    expect(isAllowedOrigin("file:///index.html")).toBe(false);
  });
});
