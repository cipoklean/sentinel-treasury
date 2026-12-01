/**
 * index.ts — the Sentinel guardian service.
 *
 *   npx tsx guardian/index.ts
 *
 * Holds the credentials the agent process must never see: the agent account's
 * recovery code (to renew its scoped EVM window) and the operator's full
 * account (to issue ML-DSA-87 mandates and run the kill switch).
 *
 * Each poll:
 *   1. renew the agent's scoped window when it runs low
 *   2. auto-issue mandates for pending over-threshold invoices within the
 *      auto-approve ceiling only after the vault has refused them with
 *      "mandate required" (larger ones wait for a human operator)
 *   3. re-link the agent's abstract-account authenticator when less than
 *      GUARDIAN_AA_RELINK_SECS (48 h) of its 7-day validity remains; never
 *      when the key is missing or revoked (a human or the kill switch did it)
 *   4. if logs/KILL exists: already-done steps are skipped, failed rounds retry
 *      after the poll interval, and after 3 failed rounds in a row the guardian
 *      stops broadcasting and logs loudly until a human acts; a completed kill
 *      writes logs/KILLED and exits with status 75.
 *      The systemd unit does not restart on 75, and while logs/KILLED exists
 *      the guardian refuses to start, so nothing reopens the rails until a
 *      human removes it.
 */
import { StargateClient } from "@cosmjs/stargate";
import {
  EthNativeSigner,
  getNetwork,
  openEvmWindowMsg,
  closeEvmWindowMsg,
  abstractaccount,
  fetchAuthenticators,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { evmWindowStatus, evmWindowCost } from "@qorechain/evm";
import { hexToBytes } from "viem";
import { createKillController, type KillStep } from "./kill.js";
import { existsSync, unlinkSync, mkdirSync, writeFileSync } from "node:fs";
import {
  operatorAccount,
  agentAccount,
  agentPrivateKey,
  GUARDIAN_POLL_MS,
  RENEW_BLOCKS,
  RENEW_TXS,
  MANDATE_AUTO_MAX_WEI,
  MANDATE_TTL_SECS,
  KILL_FILE,
  KILLED_FILE,
  KILL_EXIT_CODE,
  AA_RELINK_SECS,
  MANDATES_DIR,
} from "./env.js";
import { issueMandate } from "./mandate.js";
import { mandateRefusalSeen } from "./refusals.js";
import { AUTHENTICATOR_TTL_SECS, buildAgentLinkMsgs } from "../scripts/aa-link.js";
import { qoreDiana, ADDRESSES, REGISTRY_ABI, VAULT_ABI } from "../agent/config.js";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const net = getNetwork("testnet");
const publicClient = createPublicClient({ chain: qoreDiana, transport: http() });

const FEE = { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" };
const AA_FEE = { amount: [{ denom: "uqor", amount: "150000" }], gas: "1500000" };

async function accountSequence(address: string) {
  const res = await fetch(`${net.endpoints.rest}/cosmos/auth/v1beta1/accounts/${address}`);
  const body = (await res.json()) as any;
  const acc = body.account?.base_account ?? body.account ?? {};
  return { accountNumber: BigInt(acc.account_number ?? "0"), sequence: BigInt(acc.sequence ?? "0") };
}

async function broadcast(acc: UnifiedAccount, mode: "hybrid" | "classical", messages: any[], fee = FEE): Promise<string> {
  const { accountNumber, sequence } = await accountSequence(acc.cosmos);
  const signer = new EthNativeSigner(acc, { signMode: mode, rest: net.endpoints.rest });
  const transport = await StargateClient.connect(net.endpoints.rpc);
  try {
    const res = await signer.signAndBroadcast(transport, {
      chainId: net.chainId,
      accountNumber,
      sequence,
      fee,
      messages,
    });
    return res.transactionHash;
  } finally {
    transport.disconnect();
  }
}

const WINDOW_SCOPE = {
  blocks: 17_280n,
  maxTxs: 20n,
  maxValue: 4_000_000n,
  allowedTargets: [ADDRESSES.vault, ADDRESSES.registry],
};

async function renewWindowIfNeeded(agent: UnifiedAccount): Promise<string | null> {
  const w = await evmWindowStatus({ rest: net.endpoints.rest, address: agent.cosmos });
  const low = !w.found || !w.live || BigInt(w.remainingBlocks) < RENEW_BLOCKS || BigInt(w.remainingTxs) < RENEW_TXS;
  if (!low) return null;
  const msg = openEvmWindowMsg({ sender: agent.cosmos, ...WINDOW_SCOPE });
  const tx = await broadcast(agent, "hybrid", [msg]);
  console.log(`[guardian] window renewed: ${tx}`);
  return tx;
}

let relinkBlockedLogged = false;

async function relinkAuthenticatorIfNeeded(operator: UnifiedAccount, agentKey: `0x${string}`): Promise<string | null> {
  const agentHex = privateKeyToAccount(agentKey).address.slice(2).toLowerCase();
  const auths = await fetchAuthenticators({ rest: net.endpoints.rest, address: operator.cosmos });
  const auth = auths.find((a) => a.pubkeyHex.toLowerCase() === agentHex);
  if (!auth || auth.revoked) {
    if (!relinkBlockedLogged) {
      console.log(`[guardian] not re-linking: authenticator ${auth ? "revoked" : "missing"} — operator action required`);
      relinkBlockedLogged = true;
    }
    return null;
  }
  relinkBlockedLogged = false;
  const now = Math.floor(Date.now() / 1000);
  if (Number(auth.expiryUnix) - now >= AA_RELINK_SECS) return null;
  const expiryUnix = now + AUTHENTICATOR_TTL_SECS;
  const msgs = await buildAgentLinkMsgs({ operator, agentPrivateKey: agentKey, expiryUnix, rest: net.endpoints.rest });
  const tx = await broadcast(operator, "hybrid", msgs, AA_FEE);
  console.log(`[guardian] authenticator re-linked: ${tx} (expires ${new Date(expiryUnix * 1000).toISOString()})`);
  return tx;
}

async function issueDueMandates(operator: UnifiedAccount) {
  const nextId = (await publicClient.readContract({
    address: ADDRESSES.registry,
    abi: REGISTRY_ABI,
    functionName: "nextId",
  })) as bigint;
  const mandateThreshold = (await publicClient.readContract({
    address: ADDRESSES.vault,
    abi: VAULT_ABI,
    functionName: "mandateThreshold",
  })) as bigint;

  for (let id = 1n; id < nextId; id++) {
    const inv = (await publicClient.readContract({
      address: ADDRESSES.registry,
      abi: REGISTRY_ABI,
      functionName: "invoice",
      args: [id],
    })) as [`0x${string}`, bigint, `0x${string}`, number, bigint];
    const [vendor, amount, , status] = inv;
    if (status !== 0 || amount <= mandateThreshold || amount > MANDATE_AUTO_MAX_WEI) continue;
    if (existsSync(join(MANDATES_DIR, `mandate-${id}.json`))) continue;
    const vendorAllowed = (await publicClient.readContract({
      address: ADDRESSES.vault,
      abi: VAULT_ABI,
      functionName: "vendorAllowed",
      args: [vendor],
    })) as boolean;
    if (!vendorAllowed) continue;
    if (!(await mandateRefusalSeen(publicClient, ADDRESSES.vault, id))) continue;
    const expiry = BigInt(Math.floor(Date.now() / 1000) + MANDATE_TTL_SECS);
    const file = await issueMandate(operator, id, vendor, amount, expiry);
    console.log(`[guardian] mandate issued for invoice ${id} -> ${file}`);
  }
}

function killSteps(agent: UnifiedAccount, operator: UnifiedAccount): KillStep[] {
  const agentHex = agent.evm.slice(2).toLowerCase();
  const paused = async () => (await publicClient.readContract({ address: ADDRESSES.vault, abi: VAULT_ABI, functionName: "paused" })) as boolean;
  const opEnv = Object.fromEntries(
    readFileSync(join(import.meta.dirname, "..", ".env"), "utf8")
      .split(/\r?\n/)
      .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l.trim()))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => [m[1], m[2]]),
  );
  const opKey = privateKeyToAccount(opEnv.PRIVATE_KEY as `0x${string}`);
  return [
    {
      name: "authenticator revoked",
      isDone: async () => {
        const auths = await fetchAuthenticators({ rest: net.endpoints.rest, address: operator.cosmos });
        const auth = auths.find((a) => a.pubkeyHex.toLowerCase() === agentHex);
        return !auth || auth.revoked;
      },
      run: () => broadcast(operator, "hybrid", [
        abstractaccount.revokeAuthenticator({
          owner: operator.cosmos,
          accountAddress: operator.cosmos,
          scheme: "secp256k1",
          pubkey: hexToBytes(agent.evm as `0x${string}`),
        }),
      ]),
    },
    {
      name: "agent window closed",
      isDone: async () => {
        const w = await evmWindowStatus({ rest: net.endpoints.rest, address: agent.cosmos });
        return !w.found || !w.live;
      },
      run: () => broadcast(agent, "hybrid", [closeEvmWindowMsg(agent.cosmos)]),
    },
    {
      name: "operator window opened",
      isDone: async () => {
        if (await paused()) return true;
        const w = await evmWindowStatus({ rest: net.endpoints.rest, address: operator.cosmos });
        return !!w.live;
      },
      run: () => {
        const perTx = evmWindowCost({ gas: 3_000_000n, maxFeePerGas: 250_000_000_000n });
        const open = openEvmWindowMsg({ sender: operator.cosmos, blocks: 600n, maxTxs: 3n, maxValue: perTx * 3n });
        return broadcast(operator, "hybrid", [open]);
      },
    },
    {
      name: "vault paused",
      isDone: paused,
      run: async () => {
        const opWallet = createWalletClient({ account: opKey, chain: qoreDiana, transport: http() });
        const hash = await opWallet.writeContract({ address: ADDRESSES.vault, abi: VAULT_ABI, functionName: "setPaused", args: [true] });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") throw new Error(`setPaused receipt status ${receipt.status}`);
        return hash;
      },
    },
  ];
}

async function main() {
  if (existsSync(KILLED_FILE)) {
    console.error(`[guardian] ${KILLED_FILE} exists: the kill switch ran. Review, then delete it to resume.`);
    process.exit(KILL_EXIT_CODE);
  }
  mkdirSync(MANDATES_DIR, { recursive: true });
  const operator = operatorAccount();
  const agent = agentAccount();
  const agentKey = agentPrivateKey();
  const killer = createKillController();
  console.log(`guardian: operator ${operator.evm}, agent ${agent.evm}`);
  for (;;) {
    try {
      if (existsSync(KILL_FILE)) {
        // While KILL exists: no renewal, no mandates — nothing reopens.
        if ((await killer.tick(killSteps(agent, operator))) === "completed") {
          writeFileSync(KILLED_FILE, `${new Date().toISOString()} kill switch executed; delete this file after review to resume\n`);
          unlinkSync(KILL_FILE);
          console.log(`[guardian] kill switch executed — vault paused, both rails cut. Exiting (${KILL_EXIT_CODE}); delete logs/KILLED after review to restart.`);
          process.exit(KILL_EXIT_CODE);
        }
      } else {
        killer.reset();
        await renewWindowIfNeeded(agent);
        await relinkAuthenticatorIfNeeded(operator, agentKey).catch((e) =>
          console.error(`[guardian] relink error: ${e instanceof Error ? e.message : e}`),
        );
        await issueDueMandates(operator);
      }
    } catch (e) {
      console.error(`[guardian] poll error: ${e instanceof Error ? e.message : e}`);
    }
    await new Promise((r) => setTimeout(r, GUARDIAN_POLL_MS));
  }
}

main();
