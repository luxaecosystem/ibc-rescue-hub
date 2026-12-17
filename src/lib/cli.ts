import type { Chain } from "../types";
import { feeAmount, timeoutNanos } from "./format";

const GAS = 200_000;

export function transferFee(chain: Chain, gas = GAS): { amount: string; denom: string; gas: string } {
  return {
    amount: feeAmount(gas, chain.gasPrice.average),
    denom: chain.feeDenom,
    gas: String(gas),
  };
}

export function buildTransferCli(input: {
  chain: Chain;
  sourcePort: string;
  sourceChannel: string;
  receiver: string;
  amount: string;
  denom: string;
}): string {
  const fee = transferFee(input.chain);
  const rpc = input.chain.rpcPublic[0] ?? input.chain.rpc[0];
  const ns = timeoutNanos(10).toString();
  return [
    `${input.chain.daemon} tx ibc-transfer transfer ${input.sourcePort} ${input.sourceChannel} ${input.receiver} ${input.amount}${input.denom}`,
    `--from <chiave>`,
    `--chain-id ${input.chain.chainId}`,
    `--node ${rpc}`,
    `--fees ${fee.amount}${fee.denom}`,
    `--gas ${fee.gas}`,
    `--packet-timeout-timestamp ${ns}`,
    `-y`,
  ].join(" \\\n  ");
}
