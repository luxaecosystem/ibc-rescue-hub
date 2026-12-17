import { bech32 } from "bech32";
import { describe, expect, it } from "vitest";
import { addressPrefix, convertAddress, isBech32 } from "./bech32";

describe("address conversion", () => {
  const cosmos = bech32.encode("cosmos", bech32.toWords(new Uint8Array(20).fill(1)));

  it("rewrites only the prefix and keeps the witness data", () => {
    const osmo = convertAddress(cosmos, "osmo");
    expect(addressPrefix(osmo)).toBe("osmo");
    expect(bech32.decode(osmo).words).toEqual(bech32.decode(cosmos).words);
    expect(convertAddress(osmo, "luxa").startsWith("luxa1")).toBe(true);
  });

  it("rejects strings that are not bech32", () => {
    expect(isBech32("not an address")).toBe(false);
    expect(isBech32(cosmos)).toBe(true);
  });
});
