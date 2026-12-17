import { describe, expect, it } from "vitest";
import { classifyTransfer, firstChannel, ibcDenomHash, stripFirstHop, traceString } from "./denom";

describe("ibc denom hash", () => {
  it("matches the Osmosis ATOM voucher", async () => {
    expect(await ibcDenomHash("transfer/channel-0/uatom")).toBe(
      "ibc/27394FB092D2ECCD56123C74F36E4C1F926001CEADA9CA97EA622B25F41E5EB2",
    );
  });

  it("leaves a native denom untouched", async () => {
    expect(await ibcDenomHash("uatom")).toBe("uatom");
  });
});

describe("unwind path", () => {
  const path = "transfer/channel-0/transfer/channel-141";

  it("reads the return channel from the newest hop", () => {
    expect(firstChannel(path)).toBe("channel-0");
    expect(stripFirstHop(path)).toBe("transfer/channel-141");
    expect(traceString(stripFirstHop(path), "uatom")).toBe("transfer/channel-141/uatom");
  });

  it("classifies an unwind, a canonical hop, and a double wrap", () => {
    expect(
      classifyTransfer({
        tokenTrace: "transfer/channel-0/transfer/channel-141/uatom",
        baseDenom: "uatom",
        sourceChannel: "channel-0",
        destChannel: "channel-199",
        preferred: true,
      }),
    ).toEqual({ action: "unwind", resultTrace: "transfer/channel-141/uatom" });

    expect(
      classifyTransfer({
        tokenTrace: null,
        baseDenom: "uatom",
        sourceChannel: "channel-141",
        destChannel: "channel-0",
        preferred: true,
      }),
    ).toEqual({ action: "canonical", resultTrace: "transfer/channel-0/uatom" });

    expect(
      classifyTransfer({
        tokenTrace: "transfer/channel-0/uatom",
        baseDenom: "uatom",
        sourceChannel: "channel-699",
        destChannel: "channel-12",
        preferred: true,
      }).action,
    ).toBe("double_wrap");
  });
});
