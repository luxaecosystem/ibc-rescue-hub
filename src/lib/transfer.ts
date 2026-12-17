import { toBase64 } from "@cosmjs/encoding";
import { SigningStargateClient } from "@cosmjs/stargate";
import { MsgTransfer } from "cosmjs-types/ibc/applications/transfer/v1/tx";
import { TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import type { Chain, CosmosProvider } from "../types";
import { transferFee } from "./cli";
import { timeoutNanos } from "./format";
import { fetchAccount } from "./ibc";
import { restGet, restPost } from "./rest";
import { ensureChain } from "./wallets";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export async function sendIbcTransfer(input: {
  chain: Chain;
  provider: CosmosProvider;
  sender: string;
  receiver: string;
  denom: string;
  amount: string;
  sourceChannel: string;
  sourcePort?: string;
  signal?: AbortSignal;
}): Promise<{ hash: string; rawLog: string }> {
  await ensureChain(input.provider, input.chain);
  const account = await fetchAccount(input.chain, input.sender, input.signal);
  const fee = transferFee(input.chain);
  const signer = input.provider.getOfflineSigner(input.chain.chainId);
  const client = await SigningStargateClient.offline(signer as never);
  const timeout = timeoutNanos(10);
  const value = MsgTransfer.fromPartial({
    sourcePort: input.sourcePort ?? "transfer",
    sourceChannel: input.sourceChannel,
    token: { denom: input.denom, amount: input.amount },
    sender: input.sender,
    receiver: input.receiver,
    timeoutHeight: { revisionNumber: 0n, revisionHeight: 0n },
    timeoutTimestamp: timeout,
    memo: "rescue-hub",
  });
  const txRaw = await client.sign(
    input.sender,
    [{ typeUrl: "/ibc.applications.transfer.v1.MsgTransfer", value }],
    { amount: [{ denom: fee.denom, amount: fee.amount }], gas: fee.gas },
    "rescue-hub",
    { accountNumber: account.accountNumber, sequence: account.sequence, chainId: input.chain.chainId },
  );
  const txBytes = toBase64(TxRaw.encode(txRaw).finish());
  const broadcast = record(
    await restPost(input.chain, "/cosmos/tx/v1beta1/txs", { tx_bytes: txBytes, mode: "BROADCAST_MODE_SYNC" }, input.signal),
  );
  const check = record(broadcast.tx_response ?? broadcast.txResponse ?? broadcast);
  const hash = typeof check.txhash === "string" ? check.txhash : typeof check.tx_hash === "string" ? check.tx_hash : "";
  const checkCode = Number(check.code ?? 0);
  if (!hash) throw new Error("La chain non ha restituito l’hash della transazione.");
  if (checkCode !== 0) {
    throw new Error(typeof check.raw_log === "string" ? check.raw_log : `CheckTx code ${checkCode}`);
  }

  let rawLog = typeof check.raw_log === "string" ? check.raw_log : "";
  for (let i = 0; i < 12; i++) {
    if (input.signal?.aborted) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try {
      const json = record(await restGet(input.chain, `/cosmos/tx/v1beta1/txs/${hash}`, input.signal));
      const tx = record(json.tx_response ?? json.txResponse);
      if (typeof tx.txhash === "string" || typeof tx.code !== "undefined") {
        const code = Number(tx.code ?? 0);
        rawLog = typeof tx.raw_log === "string" ? tx.raw_log : rawLog;
        if (code !== 0) throw new Error(rawLog || `DeliverTx code ${code}`);
        return { hash, rawLog };
      }
    } catch (err) {
      if (err instanceof Error && /code/.test(err.message) && !/HTTP/.test(err.message) && !/not found/i.test(err.message)) {
        throw err;
      }
    }
  }
  return { hash, rawLog };
}
