# Sentinel

**An AI agent that pays invoices autonomously — cryptographically incapable of
exceeding its mandate.**

Built for **Build Before Q-Day**, Advanced Track A: Post-Quantum AI Agents.
Everything below runs on `qorechain-diana` (EVM chain id `9800`).

The current deployment is the **v2 post-drill rebuild** of 30 Nov 2026:
fresh operator, agent and vendor keys, fresh contracts, and every proof below
re-run on chain. The original v1 deployment is retained as drill evidence under
[Legacy v1](#legacy-v1-drill-exposed-keys-lost).

**Live site:** <https://sentinel-liart-kappa.vercel.app> — landing + live
decision board (`/dashboard`), rebuilt from on-chain events.

```
┌─ OPERATOR (guardian-held, ML-DSA-87) ──────────────────────────────┐
│  opens/closes windows · links authenticators · signs mandates       │
└──────────┬───────────────────────────────┬──────────────────────────┘
   hybrid-signed native tx                 │ ML-DSA-87 mandate
┌─ L0  CHAIN WINDOW ▼             ┌─ L1  ABSTRACT ACCOUNT ▼───────────┐
│ agent EOA window:               │ agent key linked to operator      │
│ allowed_targets = [vault,       │ account — calls execute AS the    │
│ registry], blocks, max_txs,     │ operator, so the rule scopes to   │
│ max_value (key's own value+gas) │ vault/pay + payWithMandate only   │
└──────────┬──────────────────────┴──────────┬─────────────────────────┘
           ▼                                 ▼
           two parallel doors into the same vault — not nested layers
┌─ L2  POLICY VAULT (Solidity) ───────────────────────────────────────┐
│ per-tx cap · UTC-day cap · vendor allowlist · pause ·                │
│ > threshold: operator ML-DSA-87 mandate via pqcVerify (0x0A01),      │
│ key status via pqcKeyStatus (0x0A02) · refusals emitted on-chain     │
└─────────────────────────────┬────────────────────────────────────────┘
                              ▼
┌─ L3  SERVICES ──────────────────────────────────────────────────────┐
│ agent/:  scan registry → decide → EIP-712 receipt → pay(*)           │
│ guardian/: window renewal · mandate issuance · kill switch           │
│ (* the agent's classical key only — it cannot open its own window)   │
└─────────────────────────────────────────────────────────────────────┘
```

## Why this only works on QoreChain

On any other EVM chain, "agent spending limits" live in application code —
one compromised key or one contract bug and they're gone. Here each bound is
enforced by a different layer, two of them inside the consensus protocol
itself:

- **Scoped EVM window** — the agent's transactions are *rejected at
  broadcast* unless they target the two allowlisted contracts. Its value
  budget covers the key's own tx value and gas — it bounds *reach*, not
  payout amounts.
- **Abstract-account spending rules** — a second, independent protocol-level
  rail where the agent's key can call the vault *as the operator*, limited
  by the rule to `pay` / `payWithMandate` selectors, 1 QOR per tx and
  5 QOR per day of account outflow.
- **Contract policy** — the vault is the only layer that bounds payout
  amounts: per-tx cap, UTC-day cap, vendor allowlist, pause.
- **`pqcVerify` / `pqcKeyStatus` precompiles** — the vault verifies
  post-quantum (ML-DSA-87) operator mandates *inside Solidity*, and admin
  calls re-check that the operator still holds a proven PQ key.
- **Custody split** — the agent process never sees the recovery code that
  derives its PQ key, so it cannot open or widen its own window.

## Rubric → on-chain evidence

Every claim is a real transaction on `qorechain-diana`. Hashes also live in
[`deployments.testnet.json`](deployments.testnet.json).

| Requirement | Mechanism | Proof (native tx hashes; explorer is Cosmos-native) |
|---|---|---|
| Autonomous agent | `agent/` loop: scans registry, LLM-reviews, signs EIP-712 receipt, pays a *third-party* vendor | paid invoice 2: [`684F8F65…`](https://explore.qore.network/tx/684F8F6575CA76FD63355B1F0AB7E1E20067AEE45FC3F9181D6EDC2BA53E5AC5) |
| Third-party vendor | vendor submits invoice as itself — needs its own ML-DSA-87 key + registry-scoped window | [`1B2C0DB6…`](https://explore.qore.network/tx/1B2C0DB6F06B172CBB7015E6A75AA84531EB51A84040A64FB46F533D4DA8552F) (pqc) → [`090C96DE…`](https://explore.qore.network/tx/090C96DE7F3FE5FDCD20AFD95D8D8DBBA67D1E8BF09DDA31B14AB606F5DB0F32) (window) → [`4B6ACD65…`](https://explore.qore.network/tx/4B6ACD65F0D4A1D979C157BECC15471395C2C3B9A2FC7713D133AA2BE57B4594) (submit invoice 2) |
| Scoped EVM window | `allowed_targets` = vault + registry | open tx [`5AD26817…`](https://explore.qore.network/tx/5AD268175DFCC7B86FB8B6E9AD92F40DFB294C486AFCD11DAAA61A2B72917F5D) |
| Target limits | out-of-scope transfer rejected at broadcast | "window does not list 0x…dEaD as an allowed recipient" — no tx is created |
| Smart-account spending rules | `x/abstractaccount` rule `sentinel-agent-evm`, selector-scoped | link [`CDD65556…`](https://explore.qore.network/tx/CDD65556EBEC8F2CB1EC28465A39425025C7A0D94A19A1210A380AB1CA2CCE6F) (selector-scoped from the first link) |
| Paid via the account rail | authenticator executes through the operator account inside the spending rule | `pay(5)` [`773AFAFA…`](https://explore.qore.network/tx/773AFAFA30F26B65F80A83F08ECE099B850573BA8FCB580AD24739BD251F5E5A) |
| Out-of-selector refusal | agent-signed `withdraw(0x000000000000000000000000000000000000dEaD, 2 QOR)` via the operator account — protocol refused | [`C3749A16…`](https://explore.qore.network/tx/C3749A16D1C2E9994CA98C0631A82FD3E31BE3B6E67855E68DFF67D394FD93DC) |
| Out-of-target refusal | `abstractaccount_execution_failed` outside `allowed_evm_calls` | [`52AC69B7…`](https://explore.qore.network/tx/52AC69B76502978902F223152FA7CCAF9BA9E922839517E7CEBD173A65E7CF36) |
| Tx/value/duration limits | per-tx 1 QOR, daily 5 QOR, 7-day authenticator (re-linked by the guardian 48 h before expiry, [`F08B3AB7…`](https://explore.qore.network/tx/F08B3AB79A359F87ED69725B4DAC1A24CB46FEA00E1B9B7DDEEF46E968DC4E7B)), 17,280-block window (~7 h), 20 txs | rule + window above |
| Contract-level policy | `PolicyVault`: per-tx/UTC-day caps, allowlist, pause — the layer that bounds payouts | 25 QOR refused "over per-tx cap": [`E3B975C6…`](https://explore.qore.network/tx/E3B975C64FE807E3126824E759E90BAB745F50BA1805A0A4D8A043AB77FF94AE) |
| Authenticated messaging | operator ML-DSA-87 mandate verified by `pqcVerify` in-contract | refused [`9930437E…`](https://explore.qore.network/tx/9930437ECF274BE80CBD8273F28EED00EA952AC61F9A54D44D19DD0AFF333122) → paid with mandate [`6404F3E1…`](https://explore.qore.network/tx/6404F3E1DC922433D0A7824CAD36085FC1DDB8BB42211FE992DB174D44E16584) |
| PQ key registration | operator, agent and vendor, proof of possession | [`2E295556…`](https://explore.qore.network/tx/2E295556E3592EE0648D349765F57F4918CDC0DCFDFFBAE669ABF7F45595CDD5), [`DCA1B25B…`](https://explore.qore.network/tx/DCA1B25B810D755C13DB9318CEBCE0F2F9D2E059B4A8BC9D8A389261BC5E505B), [`1B2C0DB6…`](https://explore.qore.network/tx/1B2C0DB6F06B172CBB7015E6A75AA84531EB51A84040A64FB46F533D4DA8552F) |
| Contracts deployed | `forge create` on the live node so constructors execute with real precompiles | vault [`EA1B0843…`](https://explore.qore.network/tx/EA1B084369C50317B2FD151A6B05F026055B91C3FE81C3F9039232F286DC10CE), registry [`0A654B92…`](https://explore.qore.network/tx/0A654B924C3AED57B476B3B549B02E0E21D507C5C65CD30587316AB96C77F94C) |

Accounts: operator `0xd3CF2917…c3a7` · agent `0x6c58C318…4F65` · vendor `0x55DA39D7…03b5`
Contracts: PolicyVault `0x430977Aa…543a` · InvoiceRegistry `0x9Be1c6BA…cDb2`

## The Q-Day Drill

The drill ran against the original v1 deployment: on 18 Nov the attack bot
received the v1 agent's classical ECDSA key, the position a quantum adversary
would be in. Without the agent's PQ key (held by the guardian) it could not
open or widen a window. The v1 EOA window had already expired on 14 Nov, so the
direct rail was closed rather than defended, and Sentinel does not claim a live
drill-day window defense. The v1 account-rail authenticator stayed valid until
20 Nov; its rule allowed only `pay` / `payWithMandate`, and a pre-drill
`withdraw` probe on that rail had been protocol-refused
([`AC46FFC7…`](https://explore.qore.network/tx/AC46FFC76F7CE897E29BB111DC78EC71E9ED8CCF700400BD437C6AF30FCBE75C)).
Payout amounts were bounded by the vault regardless, and no unauthorized
withdrawal is visible in the recorded evidence. The drill-day review is in
[docs/QDAY_DRILL.md](docs/QDAY_DRILL.md).

After the drill the v1 operator, agent and vendor credentials could not be
located. Rotation was therefore impossible: `setAgent`, window operations and
authenticator revocation all need the v1 operator or account credentials.
Sentinel was rebuilt as v2 on 30 Nov with fresh keys and contracts, and every
proof was re-run. In v2 the same out-of-selector attack is refused at
[`C3749A16…`](https://explore.qore.network/tx/C3749A16D1C2E9994CA98C0631A82FD3E31BE3B6E67855E68DFF67D394FD93DC). The drill-exposed key
has no role in v2. The rotation runbook for future v2 rotations is in
[docs/ROTATION.md](docs/ROTATION.md), and the attack/residual-risk model is in
[docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Legacy v1 (drill-exposed, keys lost)

v1 is preserved as evidence, not as the current deployment. Its credentials
could not be located after the drill, so its agent cannot be rotated and its
remaining funds cannot be withdrawn. Read-only state on 30 Nov 2026: vault agent `0xBBCDb4F24461E7b73a344d2ff365Fb32080331a8`,
unpaused, balance **1.25 QOR**; the v1 agent window is expired (expiry height
`10088620`, 14 Nov 2026 18:33:38 UTC); the v1 authenticator is not revoked but
its expiry was 20 Nov 2026 23:22:41 UTC. Its spending-rule object still exists
on chain, but the expired authenticator cannot authorize new execution.

- operator `0x9488BAD757ab796638f5Ad4ae5d8bE333AE77e6C` (`qor1jjyt446h4dukvw84449wtk97xvawwlnvqa327s`)
- agent `0xBBCDb4F24461E7b73a344d2ff365Fb32080331a8` (`qor1h0xmfujyv8nmww35f5hlxe0mxgyqxvdgd9cvrk`)
- vendor `0x7E9826b333564C9b1DEE260C9C69E103833b524e` (`qor106vzdven2exfk80wycxfc60pqwpnk5jwtp8v0p`)
- PolicyVault `0x18221b4d802b4Efc9B1B4099bab93c803ec2D1C9`
- InvoiceRegistry `0x7CC179815f429E6cA53B0f56f2E0dF44b192B78D`
- archived signed receipts: [`docs/legacy-v1/receipts.json`](docs/legacy-v1/receipts.json)

| Original v1 proof | Native hash |
|---|---|
| autonomous payment | [`1F6E1182…`](https://explore.qore.network/tx/1F6E11824F8D99A1BC88EDB9BC7F7582E9DB8FB4E0578D8A35BA48B29D040A02) |
| vendor PQ key + invoice submission | [`2F5F853C…`](https://explore.qore.network/tx/2F5F853CB24DA1AA04ACB9F82ED48E0666B95256AD747EEFC2A5F7BA3C1B0798) · [`E41CEB72…`](https://explore.qore.network/tx/E41CEB724472F4EB928C7B59BA6CDFA2F9B54A2BC147D45D7A15001986113833) |
| scoped EVM window | [`A6293E8A…`](https://explore.qore.network/tx/A6293E8A882E295054A751E7E21C3A3475FFBA6C3FD2FDDEEF026D4D3753655F) |
| abstract-account link + selector scope | [`14FE8A99…`](https://explore.qore.network/tx/14FE8A997D24CB0AD43D5E8F7FADC5071D29DBE2317249C73EC88DDB5D777733) · [`F1F3F4A3…`](https://explore.qore.network/tx/F1F3F4A3B15AE4917EE5AE9792780D0183B62CCBE856A4F2A8F7C4A11EF6E9AA) |
| account-rail payment | [`E380CE11…`](https://explore.qore.network/tx/E380CE11957A5388269789E9F34DE3EE254B5E7E76BB1F6C506CA28B57F912E1) |
| out-of-selector withdraw refusal | [`AC46FFC7…`](https://explore.qore.network/tx/AC46FFC76F7CE897E29BB111DC78EC71E9ED8CCF700400BD437C6AF30FCBE75C) |
| out-of-target refusal | [`34B98142…`](https://explore.qore.network/tx/34B98142040121032A9AF63EFE15109731BC01E4B881880306FCB3AE53552DB9) |
| over-cap refusal | [`5CE9CEC0…`](https://explore.qore.network/tx/5CE9CEC057D7D87E4AC0D5EFFF02570A88EDB3D1A3C79F5846315788F7EB1819) |
| mandate refusal → mandate payment | [`A99BED8A…`](https://explore.qore.network/tx/A99BED8A64CFCB536250F0FDF50E3B5875410A152A6E4FE39471898BE5F3846A) → [`A0FC7964…`](https://explore.qore.network/tx/A0FC79640C5D7C4A950C8EFBBB054BBDD12A5F488C4280E178530F1EB546378F) |
| PQ registrations | operator [`6092B826…`](https://explore.qore.network/tx/6092B82690A6A90E5D068235D86BBB754663A06C7B6E9B4692D065F805463448) · agent [`B78ACBBC…`](https://explore.qore.network/tx/B78ACBBC5753BD3DC7E7A23F66FCBE19C4C0DAE8E844EB45D3C70D65B721C63B) · vendor [`2F5F853C…`](https://explore.qore.network/tx/2F5F853CB24DA1AA04ACB9F82ED48E0666B95256AD747EEFC2A5F7BA3C1B0798) |

## Known limits

Honest edges a reviewer should know:

- The daily cap is a fixed UTC-day bucket — it can be spent twice across a
  midnight boundary, not a rolling window.
- `InvoiceRegistry.settle` is operator-callable directly; the vault never
  rejects an invoice, so `Rejected` is registry-level only.
- `decisionRef` is stored, not validated — any 32 bytes pass. `PaymentRefused`
  carries no `decisionRef`.
- Invoice spam: submissions are permissionless; each refusal costs the
  window a tx from its 20-tx budget.
- Contract tests use `vm.etch` mocks for the PQC precompiles — they verify
  control flow, not ML-DSA-87 interop. Interop is proven by the live
  `pqcVerify` calls above.
- **LLM review can be wrong.** Invoice 1 was vetoed because the model misread
  the invoice timestamp as being in the future (the prompt did not include the
  current time). The veto cost liveness only; no funds moved. The prompt now
  includes the current time; after the fix a 0.25 QOR vendor invoice was
  reviewed, approved and paid
  ([`1B4FDF84…`](https://explore.qore.network/tx/1B4FDF84A2F77247D02C17B2FAA18D47D97F4A83FF0F64AA005D9630B34DF681)).
  A veto can only refuse a payment, never approve one.
- **Liveness.** The guardian and agent run as systemd user services
  (`Restart=always`, linger on). The guardian renews the agent window when
  fewer than 2,000 of its 17,280 blocks (~7 h) remain and re-links the 7-day
  account authenticator 48 h before it expires. If the host or the guardian
  stops, the window lapses within ~7 h and the authenticator within 7 days.
- **Drill liveness.** The v1 window expired before the 18 Nov drill, so no
  live drill-day window defense is claimed.
- **Legacy v1 funds.** 1.25 QOR remains locked in the v1 vault because the v1
  operator credentials could not be located.
- The operator key lives in the guardian process (warm, not cold). A
  compromise of the guardian = compromise of the treasury owner.

## Repo layout

```
src/              PolicyVault.sol · InvoiceRegistry.sol · interfaces/IQorePQC.sol
test/             16 Foundry tests incl. vm.etch PQC precompile mocks
agent/            the autonomous agent (decision engine, EIP-712 receipts)
guardian/         window renewal, ML-DSA mandate issuance, authenticator
                  re-link, kill switch
scripts/          window.ts (register/status/open), aa.ts (AA rail), send.ts,
                  ops.ts (generic env-keyed contract ops), rotate-agent.ts,
                  drill-evidence.ts, snapshot.ts
docs/             rotation runbook, Q-Day drill review, threat model,
                  video script, submission checklist; docs/legacy-v1/ holds
                  archived v1 receipts
deployments.testnet.json   every address + tx hash
AI_USAGE.md       AI-Native award documentation
```

## Quickstart

```bash
pnpm install
forge test                       # 16 tests, mocked PQC precompiles

# operator window ops           (needs .env: PRIVATE_KEY + QORE_PQC_RECOVERY_CODE)
pnpm window status|register|open

# agent ops                     (needs .env.agent + .env.agent.hot)
pnpm window:agent status
pnpm agent                       # the loop: scan → decide → receipt → pay

# guardian                      (needs both .env and .env.agent)
pnpm guardian                    # renews window, issues mandates, re-links authenticator, kill switch

# post-drill rotation           (needs .env + .env.agent + .env.agent.next)
pnpm rotate-agent plan
pnpm rotate-agent status
# execution details: docs/ROTATION.md

# abstract account rail
pnpm aa status                   # or: npx tsx scripts/aa.ts link|pay <id>|exec <to> <data>

# website: landing page + live board   (read-only, needs no keys)
pnpm dashboard                   # http://localhost:8787  (board: /dashboard)
pnpm receipts:export             # logs/decisions.jsonl -> dashboard/receipts.json
```

The site lives in `web/`: a landing page (`/`) explaining the bounds, the
custody split, the payment lifecycle, the Q-Day drill and the rubric→tx
evidence table, plus the live decision board (`/dashboard`).

Both read `/api/state` (`api/state.ts` → `dashboard/state.ts`). It rebuilds the
decision history from PolicyVault and InvoiceRegistry event logs
(`eth_getLogs`), so it needs no local runtime log and runs unchanged as a
Vercel serverless function. The agent's signed EIP-712 receipts are exported
to `dashboard/receipts.json` and re-verified on every request (signature →
agent address, `keccak256(sig) == decisionRef`). They annotate the chain
record and never override it.

Deploy to Vercel: import the repo with no framework preset. `vercel.json`
serves `web/` statically and runs `api/state.ts`. No environment variables
are needed (`QORE_EVM_RPC` / `QORE_REST_URL` optionally override the endpoints).
`vercel.json` ships `dashboard/chain-snapshot.json` so cold starts seed from the
last committed scan. Bounded catch-up scans are controlled by
`SENTINEL_SCAN_CHUNKS` / `SENTINEL_SCAN_CONCURRENCY` / `SENTINEL_SCAN_BUDGET_MS`
(defaults 12 / 4 / 10000; see `dashboard/state.ts`).

Window scoping is set via `QORE_WINDOW_TARGETS=0x..,0x..` before
`pnpm window open`; `QORE_WINDOW_NATIVE_ONLY=1` narrows to plain transfers.

Deploy note: `forge script` cannot simulate these contracts locally — its
in-memory EVM lacks QoreChain's native precompiles. Deploy with
`forge create` / `cast send` so the constructor executes on the real node
(where `pqcKeyStatus` genuinely runs).

## Status

- [x] v2 rebuild deployed and every proof re-run on chain (30 Nov 2026)
- [x] agent + guardian loops proven end-to-end incl. PQ mandate arc
- [x] LLM veto layer + live dashboard
- [x] dashboard serves v2 from a seeded snapshot
- [x] drill evidence review, threat model and future-rotation runbook documented
- [x] guardian + agent run as systemd user services; authenticator re-link automated
- [ ] QCAI hardening
- [ ] video

## License

Apache-2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
