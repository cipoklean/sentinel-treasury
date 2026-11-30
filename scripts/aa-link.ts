/**
 * aa-link.ts — the one place that builds the agent's abstract-account link.
 *
 * Used by `scripts/aa.ts link` and by the guardian's automatic re-link. The
 * chain accepts re-registering the same key, which refreshes its expiry, so a
 * re-link is the same owner-signed [MsgUpdateSpendingRules,
 * MsgRegisterAuthenticator] transaction as the first link.
 */
import {
  getNetwork,
  authenticatorLinkMessage,
  linkAuthenticatorMsgs,
  fetchSpendingRules,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { hexToBytes, toFunctionSelector, type Hex } from "viem";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const net = getNetwork("testnet");
const deployments = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "deployments.testnet.json"), "utf8"),
);
const VAULT = deployments.contracts.PolicyVault.address as `0x${string}`;

export const AGENT_RULE_ID = "sentinel-agent-evm";
export const AUTHENTICATOR_LABEL = "sentinel-agent";
export const AUTHENTICATOR_TTL_SECS = 7 * 86_400;

// "0x<target>" alone = any function of the contract (it executes as the
// operator). Scope to the two functions the agent ever needs.
export const SELECTOR_SCOPED_CALLS = [
  `${VAULT}/${toFunctionSelector("pay(uint256,bytes32)")}`,
  `${VAULT}/${toFunctionSelector("payWithMandate(uint256,bytes32,uint64,bytes)")}`,
];

export function ruleInput(rule: any) {
  return {
    id: String(rule.id),
    perTxLimit: String(rule.perTxLimit ?? rule.per_tx_limit ?? "0"),
    dailyLimit: String(rule.dailyLimit ?? rule.daily_limit ?? "0"),
    allowedDenoms: rule.allowedDenoms ?? rule.allowed_denoms ?? [],
    enabled: Boolean(rule.enabled),
    allowedEvmCalls: rule.allowedEvmCalls ?? rule.allowed_evm_calls ?? [],
    denomLimits: rule.denomLimits ?? rule.denom_limits ?? [],
  };
}

export async function buildAgentLinkMsgs(opts: {
  operator: UnifiedAccount;
  agentPrivateKey: Hex;
  expiryUnix: number;
  rest?: string;
}) {
  const rest = opts.rest ?? net.endpoints.rest;
  const agentEth = privateKeyToAccount(opts.agentPrivateKey);
  const agentAddrBytes = hexToBytes(agentEth.address);

  // Possession proof: the agent's EIP-191 personal_sign over the link message.
  const linkMsg = authenticatorLinkMessage(net.chainId, opts.operator.cosmos, "secp256k1", agentAddrBytes);
  const possessionProof = hexToBytes(await agentEth.signMessage({ message: linkMsg }));

  const agentRule = {
    id: AGENT_RULE_ID,
    // Bounds the operator account's own outflow when this key authorizes it.
    // The vault-internal caps are a separate contract layer.
    perTxLimit: "1000000",
    dailyLimit: "5000000",
    allowedDenoms: [],
    enabled: true,
    // Selector-scoped: pay/payWithMandate only. A bare address would trust
    // every function — including operator-only withdraw/setPolicy — since
    // the call executes as the operator.
    allowedEvmCalls: SELECTOR_SCOPED_CALLS,
    denomLimits: [],
  };
  // MsgUpdateSpendingRules replaces the account-wide rule set wholesale, so
  // keep unrelated rules instead of silently dropping them.
  const existingRules = await fetchSpendingRules({ rest, address: opts.operator.cosmos }).catch((err: unknown) => {
    if (err instanceof Error && err.message.includes("HTTP 404")) return { rules: [] };
    throw err;
  });
  const preservedRules = existingRules.rules
    .filter((rule) => rule.id !== agentRule.id)
    .map(ruleInput);

  return linkAuthenticatorMsgs({
    owner: opts.operator.cosmos,
    account: opts.operator.cosmos,
    chainId: net.chainId,
    scheme: "secp256k1",
    pubkey: agentAddrBytes,
    permissions: ["evm"],
    expiryUnix: opts.expiryUnix,
    label: AUTHENTICATOR_LABEL,
    possessionProof,
    spendingRules: [agentRule, ...preservedRules],
  });
}
