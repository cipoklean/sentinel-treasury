import type { PublicClient } from "viem";
import { VAULT_ABI } from "../agent/config.js";

export async function mandateRefusalSeen(
  client: PublicClient,
  vault: `0x${string}`,
  invoiceId: bigint,
  lookbackBlocks = 24_000n,
): Promise<boolean> {
  const head = await client.getBlockNumber();
  for (let scanned = 0n; scanned < lookbackBlocks; scanned += 8_000n) {
    const toBlock = head - scanned;
    const remaining = lookbackBlocks - scanned;
    const span = remaining < 8_000n ? remaining - 1n : 7_999n;
    const fromBlock = toBlock > span ? toBlock - span : 0n;
    const logs = await client.getContractEvents({
      address: vault,
      abi: VAULT_ABI,
      eventName: "PaymentRefused",
      args: { invoiceId },
      fromBlock,
      toBlock,
    });
    if (logs.some((log) => log.args.reason === "mandate required")) return true;
    if (fromBlock === 0n) break;
  }
  return false;
}
