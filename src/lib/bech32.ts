import { bech32 } from "bech32";

export function cleanBech32(address: string): string {
  return address.replace(/[\s\u200B-\u200D\uFEFF]/g, "").toLowerCase();
}

export function convertAddress(address: string, prefix: string): string {
  const decoded = bech32.decode(cleanBech32(address));
  if (decoded.prefix === prefix) return cleanBech32(address);
  return bech32.encode(prefix, decoded.words);
}

export function addressPrefix(address: string): string {
  return bech32.decode(cleanBech32(address)).prefix;
}

export function isBech32(address: string): boolean {
  try {
    bech32.decode(cleanBech32(address));
    return true;
  } catch {
    return false;
  }
}

export function evmToBech32(ethAddress: string, prefix: string): string {
  const hex = ethAddress.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{40}$/.test(hex)) {
    throw new Error("Invalid EVM address");
  }
  const bytes = new Uint8Array(20);
  for (let i = 0; i < 20; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bech32.encode(prefix, bech32.toWords(bytes));
}
