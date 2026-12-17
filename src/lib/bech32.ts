import { bech32 } from "bech32";

export function convertAddress(address: string, prefix: string): string {
  const decoded = bech32.decode(address);
  if (decoded.prefix === prefix) return address;
  return bech32.encode(prefix, decoded.words);
}

export function addressPrefix(address: string): string {
  return bech32.decode(address.trim()).prefix;
}

export function isBech32(address: string): boolean {
  try {
    bech32.decode(address.trim());
    return true;
  } catch {
    return false;
  }
}
