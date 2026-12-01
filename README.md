# Sentinel

**An autonomous invoice-paying agent on QoreChain whose spending limits live outside the agent.**

> AI agents can already sign transactions. The risk is that a stolen key or a
> bad model output becomes unlimited spending authority. Sentinel keeps every
> limit out of the agent's reach: two QoreChain protocol rails decide where its
> key can act, a Solidity vault decides what actually gets paid, and any payment
> above 2 QOR needs an operator ML-DSA-87 signature that the vault verifies on
> chain.

- **Track:** Build Before Q-Day · Advanced Track A: Post-Quantum AI Agents
- **Live site:** <https://sentinel-liart-kappa.vercel.app> · live decision board: [`/dashboard`](https://sentinel-liart-kappa.vercel.app/dashboard), rebuilt from chain events
- **Network:** `qorechain-diana` testnet (EVM chain id `9800`). Every address and hash is also in [`deployments.testnet.json`](deployments.testnet.json)
- **Capabilities:** scoped EVM windows · `x/abstractaccount` spending rules · `pqcVerify` / `pqcKeyStatus` precompiles · hybrid ML-DSA-87 signing
- **Docs:** [threat model](docs/THREAT_MODEL.md) · [Q-Day drill review](docs/QDAY_DRILL.md) · [rotation runbook](docs/ROTATION.md) · [AI usage](AI_USAGE.md)

The current deployment is the **v2 rebuild of 30 Nov 2026**: fresh operator,
agent and vendor keys, fresh contracts, every proof re-run on chain. The
original v1 deployment, the one exposed in the Q-Day Drill, is kept as evidence
under [Q-Day Drill and the v2 rebuild](#q-day-drill-and-the-v2-rebuild).

## Why This Matters

- **Stolen keys cause most losses.** Private-key compromises were the largest
  share of stolen crypto in 2024, at 43.8% of $2.2 billion
  ([Chainalysis, Dec 2024](https://www.chainalysis.com/blog/crypto-hacking-stolen-funds-2025/)).
  More than $3.4 billion was stolen from January to early December 2025, and
  Chainalysis points to attacks on "private key infrastructure and signing
  processes"
  ([Chainalysis, Dec 2025](https://www.chainalysis.com/blog/crypto-hacking-stolen-funds-2026/)).
  An autonomous agent always holds a hot signing key.
- **ECDSA is scheduled for retirement.** NIST will deprecate ECDSA after 2030
  and disallow it after 2035, because a cryptanalytically relevant quantum
  computer breaks it with Shor's algorithm
  ([NIST IR 8547, Oct 2026, Table 2](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf)).
  Its replacement, ML-DSA, was standardized in
  [FIPS 204 (Aug 2024)](https://csrc.nist.gov/pubs/fips/204/final). Sentinel
  uses ML-DSA-87, security category 5 (NIST IR 8547, Table 3).

Sentinel assumes the agent's ECDSA key will eventually be stolen or forged.
The design goal is that whoever holds that key gets only a small, bounded
slice of authority.

## How It Works

```
┌─ GUARDIAN  operator keys + the agent's PQ recovery code ───────────────────┐
│ renews the agent's window · links the agent key to the operator account    │
│ signs operator ML-DSA-87 mandates above 2 QOR · kill switch                │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │ window, authenticator, mandate files
                                      ▼
┌─ AGENT  classical secp256k1 key only ──────────────────────────────────────┐
│ scan registry → policy → LLM veto? → EIP-712 receipt → pay                 │
└─────────────────┬────────────────────────────────────────┬─────────────────┘
                  ▼                                        ▼
┌─ L0  SCOPED EVM WINDOW ────────────┐  ┌─ L1  ABSTRACT-ACCOUNT RULE ────────┐
│ door 1: the agent's own EOA        │  │ door 2: agent key as authenticator │
│ targets: vault + registry only     │  │ executes as the operator, only     │
│ 17,280 blocks · 20 txs · 4 QOR     │  │ vault.pay / vault.payWithMandate   │
│ else: rejected at broadcast        │  │ 1 QOR/tx, 5 QOR/day, 7-day expiry  │
└─────────────────┬──────────────────┘  └──────────────────┬─────────────────┘
                  └───────────────────┬────────────────────┘
                                      │ two parallel doors, one vault
                                      ▼
┌─ L2  POLICYVAULT (Solidity) · the only payout bound ───────────────────────┐
│ pause · vendor allowlist · 5 QOR per tx · 20 QOR per UTC day               │
│ > 2 QOR: pqcKeyStatus (0x0A02) loads the operator's registered key,        │
│          pqcVerify (0x0A01) checks the ML-DSA-87 mandate                   │
│ refusals are emitted as PaymentRefused events, not reverted                │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      ▼
         vendor paid · PaymentExecuted / PaymentRefused → live board
```

The life of one payment:

1. **Scan.** The agent reads pending invoices from `InvoiceRegistry`.
2. **Decide.** [`agent/policy.ts`](agent/policy.ts) applies the vault's checks
   in the same order: pause, allowlist, per-tx cap, daily cap, mandate
   threshold.
3. **Review.** An LLM ([`agent/llm.ts`](agent/llm.ts)) may veto an approved
   payment. It can never approve a refused one.
4. **Sign.** The agent signs an EIP-712 decision receipt. `decisionRef =
   keccak256(signature)` is sent with the payment.
5. **Admit.** The node checks the agent's window (target, tx count, value,
   expiry) or the account rule (selector, limits, expiry) before anything
   executes.
6. **Settle.** The vault checks its policy again and, above 2 QOR, verifies
   the operator's ML-DSA-87 mandate.
7. **Record.** `PaymentExecuted` or `PaymentRefused` lands on chain. The board
   rebuilds the full history from these events.

A separate **guardian** ([`guardian/`](guardian/)) holds the keys the agent
must never see. It renews the agent's window, issues mandates up to 4 QOR,
re-links the account authenticator before it expires, and runs the kill switch.

## Architecture & Capability Mapping

| QoreChain capability | Where in Sentinel | What it powers |
|---|---|---|
| Scoped EVM authorisation window (`MsgOpenEVMWindow`, `allowed_targets`) | [`scripts/window.ts`](scripts/window.ts), [`guardian/index.ts`](guardian/index.ts) | The agent's EOA can only reach PolicyVault and InvoiceRegistry: 17,280 blocks, 20 txs, a 4 QOR value-plus-gas budget. The vendor's window allows the registry only. |
| Hybrid secp256k1 + ML-DSA-87 native signing | `@qorechain/sdk` `EthNativeSigner` | Opening a window or linking an authenticator needs the account's PQ key. The agent process doesn't hold it, so it can't widen its own scope. |
| PQ key registration with proof of possession | `pnpm window register` | ML-DSA-87 keys for the operator, agent and vendor. |
| `x/abstractaccount` authenticator + spending rule | [`scripts/aa.ts`](scripts/aa.ts), [`scripts/aa-link.ts`](scripts/aa-link.ts) | A second, independent rail. The agent key executes as the operator, but rule `sentinel-agent-evm` only allows vault `pay` (`0x8e6bee97`) and `payWithMandate` (`0xcc444de3`), up to 1 QOR per tx and 5 QOR per day. The authenticator lasts 7 days and the guardian re-links it. |
| `pqcVerify` precompile `0x0A01` | [`PolicyVault._verifyOperatorMandate`](src/PolicyVault.sol) | Payments above 2 QOR need an operator ML-DSA-87 mandate, verified inside Solidity. |
| `pqcKeyStatus` precompile `0x0A02` | [`PolicyVault`](src/PolicyVault.sol) constructor + every admin call | Mandates are verified against the operator's chain-registered key, never a key the caller supplies. Admin calls revert unless the operator still holds a possession-proven PQ key. |
| EVM event logs (`eth_getLogs`) | [`dashboard/state.ts`](dashboard/state.ts), [`api/state.ts`](api/state.ts) | The live board rebuilds the history from vault and registry events and re-verifies every signed receipt. |

### On-chain evidence (Track A rubric → transaction)

Every claim below is a real `qorechain-diana` transaction. The links point at
native transaction hashes because the explorer indexes the Cosmos-native
wrapper. EVM hashes are kept in `deployments.testnet.json`.

| Requirement | Mechanism | Proof |
|---|---|---|
| Autonomous agent | `agent/` loop scans the registry, gets an LLM review, signs an EIP-712 receipt and pays a third-party vendor | paid invoice 2: [`684F8F65…`](https://explore.qore.network/tx/684F8F6575CA76FD63355B1F0AB7E1E20067AEE45FC3F9181D6EDC2BA53E5AC5) |
| Third-party vendor | The vendor submits invoices as itself, using its own ML-DSA-87 key and a window scoped to the registry | [`1B2C0DB6…`](https://explore.qore.network/tx/1B2C0DB6F06B172CBB7015E6A75AA84531EB51A84040A64FB46F533D4DA8552F) (PQ key) → [`090C96DE…`](https://explore.qore.network/tx/090C96DE7F3FE5FDCD20AFD95D8D8DBBA67D1E8BF09DDA31B14AB606F5DB0F32) (window) → [`4B6ACD65…`](https://explore.qore.network/tx/4B6ACD65F0D4A1D979C157BECC15471395C2C3B9A2FC7713D133AA2BE57B4594) (invoice 2) |
| Scoped EVM window | `allowed_targets` = vault + registry | open: [`5AD26817…`](https://explore.qore.network/tx/5AD268175DFCC7B86FB8B6E9AD92F40DFB294C486AFCD11DAAA61A2B72917F5D) |
| Target limits | Agent EOA transfer to `0x…dEaD` | rejected at broadcast: "window does not list 0x…dEaD as an allowed recipient". No tx is created. |
| Smart-account spending rules | `x/abstractaccount` rule `sentinel-agent-evm`, selector-scoped from the first link | link: [`CDD65556…`](https://explore.qore.network/tx/CDD65556EBEC8F2CB1EC28465A39425025C7A0D94A19A1210A380AB1CA2CCE6F) |
| Paid via the account rail | Agent authenticator executes `pay(5)` as the operator, inside the rule | [`773AFAFA…`](https://explore.qore.network/tx/773AFAFA30F26B65F80A83F08ECE099B850573BA8FCB580AD24739BD251F5E5A) |
| Out-of-selector refusal | Agent-signed `withdraw(0x…dEaD, 2 QOR)` through the operator account | refused: [`C3749A16…`](https://explore.qore.network/tx/C3749A16D1C2E9994CA98C0631A82FD3E31BE3B6E67855E68DFF67D394FD93DC) |
| Out-of-target refusal | Agent-signed call to the registry, which isn't in `allowed_evm_calls` | refused: [`52AC69B7…`](https://explore.qore.network/tx/52AC69B76502978902F223152FA7CCAF9BA9E922839517E7CEBD173A65E7CF36) |
| Tx/value/duration limits | Rule: 1 QOR/tx, 5 QOR/day, 7-day authenticator (re-linked: [`F08B3AB7…`](https://explore.qore.network/tx/F08B3AB79A359F87ED69725B4DAC1A24CB46FEA00E1B9B7DDEEF46E968DC4E7B)). Window: 17,280 blocks (~7 h), 20 txs (renewed automatically by the guardian: [`4B3E64B6…`](https://explore.qore.network/tx/4B3E64B63A16B154B265EE2D6F486C9C982761E2EE8CC78F709D0895D1BF7CE6)) | rule + window above |
| Contract-level policy | `PolicyVault`: per-tx and UTC-day caps, allowlist, pause. The only layer that bounds payout amounts. | 25 QOR refused, over the per-tx cap: [`E3B975C6…`](https://explore.qore.network/tx/E3B975C64FE807E3126824E759E90BAB745F50BA1805A0A4D8A043AB77FF94AE) |
| Authenticated messaging | Operator ML-DSA-87 mandate, verified in the contract by `pqcVerify` | refused without one: [`9930437E…`](https://explore.qore.network/tx/9930437ECF274BE80CBD8273F28EED00EA952AC61F9A54D44D19DD0AFF333122) → paid with one: [`6404F3E1…`](https://explore.qore.network/tx/6404F3E1DC922433D0A7824CAD36085FC1DDB8BB42211FE992DB174D44E16584) |
| PQ key registration | Operator, agent and vendor, each with proof of possession | [`2E295556…`](https://explore.qore.network/tx/2E295556E3592EE0648D349765F57F4918CDC0DCFDFFBAE669ABF7F45595CDD5), [`DCA1B25B…`](https://explore.qore.network/tx/DCA1B25B810D755C13DB9318CEBCE0F2F9D2E059B4A8BC9D8A389261BC5E505B), [`1B2C0DB6…`](https://explore.qore.network/tx/1B2C0DB6F06B172CBB7015E6A75AA84531EB51A84040A64FB46F533D4DA8552F) |
| Contracts deployed | `forge create` on the live node, so the constructors run against the real precompiles | vault [`EA1B0843…`](https://explore.qore.network/tx/EA1B084369C50317B2FD151A6B05F026055B91C3FE81C3F9039232F286DC10CE), registry [`0A654B92…`](https://explore.qore.network/tx/0A654B924C3AED57B476B3B549B02E0E21D507C5C65CD30587316AB96C77F94C) |

**Reading refusals on the explorer:** a refusal is still a successful
transaction (code 0). Account-rail refusals carry an
`abstractaccount_execution_failed` event, and the call never executes. Vault
refusals emit `PaymentRefused`, and nothing moves.

### Deployed (v2)

| Role | EVM address | Explorer |
|---|---|---|
| PolicyVault | `0x430977AaaE9De098Da36C296C8E2D5c878F4543a` | [`qor1gvyh…t6zx`](https://explore.qore.network/address/qor1gvyh024wnhsf3k3kc2tv3ck4epu0g4p66yt6zx) |
| InvoiceRegistry | `0x9Be1c6BA986f04ae6f35b94CEd2bCb2D9C8dcDb2` | [`qor1n0su…ezex`](https://explore.qore.network/address/qor1n0sudw5cduz2ume4h9xw627t9kwgmndj2eezex) |
| Operator (guardian-held) | `0xd3CF29176c87Aa9fB8170Ff6109344C534b0c3a7` | [`qor1608j…kdum`](https://explore.qore.network/address/qor1608jj9mvs74flwqhplmppy6yc56tpsa870kdum) |
| Agent (hot, classical key) | `0x6c58C3180CAEedAd50E7D8E04324B120fc6C4F65` | [`qor1d3vv…dlk8d`](https://explore.qore.network/address/qor1d3vvxxqv4mk66588mrsyxf93yr7xcnm9ddlk8d) |
| Vendor (third party) | `0x55DA39D7a2B4d503DDE267441e3a4b31231B03b5` | [`qor12hdr…qu7f`](https://explore.qore.network/address/qor12hdrn4azkn2s8h0zvazpuwjtxy33kqa4d2qu7f) |

## Try It in 5 Minutes (Judge Walkthrough)

No keys or funds are needed for any of these steps.

1. **Watch it decide.** Open the
   [live board](https://sentinel-liart-kappa.vercel.app/dashboard). It lists
   every invoice with its on-chain outcome, the agent's remaining window
   budget, the vault balance, and each signed receipt re-verified against the
   agent address.
2. **Check the post-quantum step.** Open the mandate payment
   [`6404F3E1…`](https://explore.qore.network/tx/6404F3E1DC922433D0A7824CAD36085FC1DDB8BB42211FE992DB174D44E16584).
   Then open the refusal just before it,
   [`9930437E…`](https://explore.qore.network/tx/9930437ECF274BE80CBD8273F28EED00EA952AC61F9A54D44D19DD0AFF333122):
   the same invoice, without a mandate, refused with "mandate required".
3. **Run the tests.**
   ```bash
   git clone https://github.com/cipoklean/sentinel-treasury && cd sentinel-treasury
   pnpm install --frozen-lockfile
   forge test             # 16 contract tests, PQC precompiles mocked with vm.etch
   pnpm test:guardian     # 7 kill-switch tests, mocked chain
   pnpm typecheck
   ```
4. **Read the live rails yourself.**
   ```bash
   pnpm rotate-agent status   # vault agent, live window, authenticator, selector-scoped rule
   pnpm drill-evidence        # replays the Q-Day drill window from chain data
   ```
5. **Run the site locally.** `pnpm dashboard`, then open
   <http://localhost:8787>. It uses the same handler Vercel runs and needs no
   keys.

## Safety, Privacy & Guardrails

1. **The hot process is the weakest one.** [`agent/config.ts`](agent/config.ts)
   loads only the agent's classical `PRIVATE_KEY`. PQ recovery codes are
   loaded only by [`guardian/env.ts`](guardian/env.ts). The agent therefore
   cannot open or widen a window, link an authenticator, or sign a mandate.
2. **Two protocol rails, one vault.** The agent's window admits calls to the
   vault and registry only. Its account rule admits only the vault's `pay` and
   `payWithMandate` selectors. Everything else is refused by consensus before
   any contract code runs.
3. **The vault alone bounds payouts.** It enforces an allowlist, a pause, a
   5 QOR per-tx cap and a 20 QOR cap per UTC day. Refusals are emitted on
   chain, not reverted, so they stay auditable.
4. **Large payments need a post-quantum signature.** Above 2 QOR, the operator
   must sign a domain-separated message (`sentinel-mandate-v1`, chain id,
   vault, invoice id, vendor, amount, expiry). The vault checks it against the
   operator's chain-registered key. The guardian auto-signs only up to 4 QOR,
   and its mandates expire after 1 hour.
5. **The LLM is veto-only.** It can refuse a payment the policy approved, but
   never approve one it refused. LLM errors or timeouts fall back to the
   deterministic verdict, and the vault re-checks the payment either way.
6. **The kill switch fails safe.** Creating `logs/KILL` makes the guardian
   revoke the authenticator, close the agent's window and pause the vault. It
   skips steps that are already done and retries a failed round only after
   the poll interval. After 3 failed rounds in a row it stops broadcasting and
   logs loudly. Once the kill completes it writes `logs/KILLED`, exits, and
   won't start again until a human removes that file.
7. **No secrets in the repo.** All `.env*` files except `.env.example` are
   gitignored. Exported receipts hold only public data: the decision, its
   signature and the agent address.

What Sentinel deliberately does not do: protect against a compromised operator
or guardian, verify that invoices match real-world services, or claim
production readiness. It runs on testnet, and its contracts are unaudited.

### Known limits

- **Fixed UTC-day cap.** The daily cap is a fixed UTC-day bucket, not a
  rolling window, so it can be spent twice across midnight.
- **`InvoiceRegistry.settle`** can be called by the operator directly. The
  vault never marks an invoice `Rejected`; that status exists only at the
  registry level.
- **`decisionRef`** is stored, not validated: the vault accepts any 32 bytes.
  `PaymentRefused` carries no `decisionRef`.
- **Invoice spam.** Submission is permissionless, and every on-chain refusal
  uses one of the window's 20 txs.
- **Mocked PQC in tests.** The Foundry tests mock the precompiles with
  `vm.etch`, so they check control flow, not ML-DSA-87 interop. Interop is
  proven by the live `pqcVerify` transaction above.
- **The LLM can be wrong.** Invoice 1 was vetoed because the model misread its
  timestamp as being in the future; the prompt didn't include the current
  time. No funds moved. The prompt now includes the time, and invoice 6 was
  then reviewed, approved and paid
  ([`1B4FDF84…`](https://explore.qore.network/tx/1B4FDF84A2F77247D02C17B2FAA18D47D97F4A83FF0F64AA005D9630B34DF681)).
- **Liveness depends on the host.** The guardian and agent run as systemd user
  services. The guardian renews the agent's window when fewer than 2,000 of its
  17,280 blocks remain, and re-links the 7-day authenticator 48 h before it
  expires. If the host stops, the window lapses within ~7 h, and the
  authenticator within 7 days.
- **The operator key is warm.** It lives in the guardian process, not in cold
  storage, so compromising the guardian compromises the treasury owner.
- **1.25 QOR is locked in the retired v1 vault**, because the v1 operator
  credentials were lost.

### Q-Day Drill and the v2 rebuild

For the 18 Nov drill, the attack bot received the v1 agent's classical ECDSA
key, the position a quantum adversary would be in. Without the agent's PQ key,
which the guardian held, it could not open or widen a window.

- **No live window defense on drill day.** The v1 EOA window had already
  expired on 14 Nov, so that rail was closed, not defended. Sentinel doesn't
  claim a live drill-day window defense.
- **The account rail was still bounded.** The v1 authenticator stayed valid
  until 20 Nov, and its rule allowed only `pay` and `payWithMandate`. A
  pre-drill `withdraw` probe on that rail had been refused by the protocol
  ([`AC46FFC7…`](https://explore.qore.network/tx/AC46FFC76F7CE897E29BB111DC78EC71E9ED8CCF700400BD437C6AF30FCBE75C)).
- **No unauthorized withdrawal** is visible in the recorded evidence. The vault
  bounded payout amounts regardless.

After the drill, the v1 operator, agent and vendor credentials could not be
located. Rotation was therefore impossible: `setAgent`, window operations and
authenticator revocation all need those credentials. Sentinel was rebuilt as v2
on 30 Nov with fresh keys and contracts, and every proof was re-run. The
drill-exposed key has no role in v2. In v2 the same out-of-selector attack is
refused at
[`C3749A16…`](https://explore.qore.network/tx/C3749A16D1C2E9994CA98C0631A82FD3E31BE3B6E67855E68DFF67D394FD93DC).

The full review, including what must *not* be claimed, is in
[docs/QDAY_DRILL.md](docs/QDAY_DRILL.md). Future v2 key rotations follow
[docs/ROTATION.md](docs/ROTATION.md).

<details>
<summary>Legacy v1 deployment (drill-exposed, keys lost)</summary>

Read-only state on 30 Nov 2026: vault agent `0xBBCDb4F24461E7b73a344d2ff365Fb32080331a8`,
unpaused, balance **1.25 QOR**. The v1 agent window expired at height `10088620`
(14 Nov 2026 18:33:38 UTC). The v1 authenticator was never revoked, but it
expired on 20 Nov 2026 23:22:41 UTC, so no v1 rail can authorize new execution.

- operator `0x9488BAD757ab796638f5Ad4ae5d8bE333AE77e6C` (`qor1jjyt446h4dukvw84449wtk97xvawwlnvqa327s`)
- agent `0xBBCDb4F24461E7b73a344d2ff365Fb32080331a8` (`qor1h0xmfujyv8nmww35f5hlxe0mxgyqxvdgd9cvrk`)
- vendor `0x7E9826b333564C9b1DEE260C9C69E103833b524e` (`qor106vzdven2exfk80wycxfc60pqwpnk5jwtp8v0p`)
- PolicyVault `0x18221b4d802b4Efc9B1B4099bab93c803ec2D1C9`
- InvoiceRegistry `0x7CC179815f429E6cA53B0f56f2E0dF44b192B78D`
- archived signed receipts: [`docs/legacy-v1/receipts.json`](docs/legacy-v1/receipts.json)

| v1 proof | Native hash |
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

</details>

## Engineering Highlights (Verified)

Measured on 1 Dec 2026 unless noted.

- **ML-DSA-87 verified inside Solidity.** The `payWithMandate` transaction
  carries a 4,627-byte ML-DSA-87 signature (4,804 bytes of calldata), and the
  vault verifies it with `pqcVerify`, using 258,438 gas in total. A plain `pay`
  uses 137,074 gas, and an on-chain refusal 55,225–62,200 gas.
- **Every cited hash resolves.** All 103 transaction hashes cited across the
  README, docs, site and deployment file were found on chain (63 native, 40
  EVM), each with a success code.
- **Live results.** 9 invoices: 6 paid (one through the account rail, two with
  an ML-DSA-87 mandate), 4 refusals on chain, and 1 LLM veto off chain. 8 QOR
  settled, and all 10 signed receipts re-verify. Invoices 7–9
  (`INV-VIDEO-001`/`CAP-002`/`MANDATE-003`) are the demo-video sequence: an
  ordinary payment, an over-cap refusal and a mandate-required payment, all
  recorded live in one take.
- **Board latency.** Three `/api/state` requests on Vercel returned HTTP 200 in
  0.06–0.63 s. Cold starts seed from a committed snapshot, then scan at most
  12 chunks of 8,000 blocks per request within a 10 s budget.
- **Unattended operation.** The guardian service renewed the agent window on
  its own at 30 Nov 18:42, 1 Dec 00:54 and 1 Dec 08:04 UTC, roughly 6 h apart,
  with 0 crash restarts. Every renewal is listed under
  `guardianWindowRenewals` in `deployments.testnet.json`.
- **Tests.** 16/16 Foundry tests and 7/7 guardian kill-switch unit tests
  (mocked chain, `pnpm test:guardian`) pass, and `pnpm typecheck` is clean.
  A fresh clone of the public repo passed `forge test`, `pnpm typecheck`,
  `pnpm drill-evidence`, `pnpm rotate-agent status` and `pnpm dashboard`
  without any keys.
- **Observed fees.** A window, registration or transfer costs 0.10 QOR as a
  native tx. An abstract-account tx costs 0.15 QOR, paid by the operator
  account.

## Repository Structure

```
src/
  PolicyVault.sol            treasury + payout policy + ML-DSA-87 mandate check
  InvoiceRegistry.sol        vendor-submitted invoices
  interfaces/IQorePQC.sol    pqcVerify / pqcKeyStatus precompile interface
test/PolicyVault.t.sol       16 Foundry tests, vm.etch PQC precompile mocks
agent/                       index.ts (loop), config.ts, policy.ts, llm.ts (veto-only), receipt.ts
guardian/                    index.ts (renewal, re-link, mandates, kill loop), env.ts, mandate.ts,
                             kill.ts + kill.test.ts (kill-switch rounds, retry and halt)
scripts/
  window.ts                  PQ key register, window status/open, recovery code
  aa.ts, aa-link.ts          abstract-account status/link/scope/revoke/pay/exec
  ops.ts, send.ts            env-keyed contract calls, native transfers
  rotate-agent.ts            future agent-key rotation + keyless status
  drill-evidence.ts          read-only Q-Day drill replay
  snapshot.ts, export-receipts.ts, check-tx.ts
dashboard/                   state.ts (chain-derived state), serve.ts, snapshot, receipts
api/state.ts                 Vercel function → dashboard/state.ts
web/                         landing page, /dashboard board, assets
docs/                        threat model, Q-Day drill review, rotation runbook,
                             legacy-v1/receipts.json
deployments.testnet.json     every address and tx hash (v2 + legacy v1)
AI_USAGE.md                  AI-Native award documentation
```

## Local Development & Verification

Requirements: Node.js 20.11 or later, pnpm, and Foundry.

```bash
pnpm install --frozen-lockfile
forge build && forge test
pnpm test:guardian
pnpm typecheck
pnpm dashboard                     # site + /api/state on http://localhost:8787
```

### Credentials

Every file is local and gitignored; [`.env.example`](.env.example) shows the
fields. Never paste these files anywhere.

| File | Contents | Used by |
|---|---|---|
| `.env` | operator `PRIVATE_KEY` + `QORE_PQC_RECOVERY_CODE`, `QORE_NETWORK=testnet` | guardian, operator scripts, `forge create` / `cast send` |
| `.env.agent` | agent `PRIVATE_KEY` + `QORE_PQC_RECOVERY_CODE` | guardian only (window renewal, re-link) |
| `.env.agent.hot` | agent `PRIVATE_KEY` only, plus `LLM_BASE_URL` / `LLM_MODEL` / `LLM_API_KEY`, `AGENT_POLL_MS` | the agent loop |
| `.env.vendor` | vendor `PRIVATE_KEY` + `QORE_PQC_RECOVERY_CODE` | invoice submission |

`pnpm rotate-agent create-env <file>` writes a fresh `PRIVATE_KEY` and
`QORE_PQC_RECOVERY_CODE` with mode 0600, without printing them. `pnpm window`,
`pnpm window:agent`, `pnpm aa`, `pnpm guardian` and `pnpm agent` stop with a
missing-file error until these files exist.

### Deploy from scratch (in order)

On QoreChain, every EVM transaction needs a registered ML-DSA-87 key and a
live EVM window for the sender. So the operator registers and opens a window
*before* `forge create`. Don't use `forge script`: its local EVM has no
QoreChain precompiles, and the PolicyVault constructor calls `pqcKeyStatus`.

```bash
# 1. operator: PQ key + an unscoped deploy window (the deposit's value counts toward max value)
pnpm window register
QORE_WINDOW_BLOCKS=3000 QORE_WINDOW_TXS=10 QORE_WINDOW_MAX_UQOR=17000000 pnpm window open

# 2. fund the agent and vendor on the native lane
pnpm send <AGENT_QOR1> 3
pnpm send <VENDOR_QOR1> 1

# 3. contracts. PK stays a plain shell variable: exporting PRIVATE_KEY would override
#    the --env-file of every later pnpm/tsx command. The key passes on the command line;
#    use a Foundry keystore outside throwaway testnet setups.
PK=$(sed -n 's/^PRIVATE_KEY=//p' .env)
forge create src/InvoiceRegistry.sol:InvoiceRegistry --rpc-url qorechain_testnet --private-key "$PK" --broadcast
forge create src/PolicyVault.sol:PolicyVault --rpc-url qorechain_testnet --private-key "$PK" --broadcast \
  --constructor-args <REGISTRY> <AGENT_EVM> 5000000000000000000 20000000000000000000 2000000000000000000
cast send <REGISTRY> "setVault(address)" <VAULT> --rpc-url qorechain_testnet --private-key "$PK"

# 4. record the new addresses in deployments.testnet.json (operator, agent, vendor, contracts.*.address).
#    The agent, guardian, scripts and dashboard all read them from there.

# 5. vault setup: allowlist the vendor, deposit the treasury
cast send <VAULT> "setVendorAllowed(address,bool)" <VENDOR_EVM> true --rpc-url qorechain_testnet --private-key "$PK"
cast send <VAULT> "deposit()" --value 10ether --rpc-url qorechain_testnet --private-key "$PK"

# 6. agent and vendor: PQ keys + scoped windows (native txs signed with each account's own keys)
pnpm window:agent register
QORE_WINDOW_TARGETS=<VAULT>,<REGISTRY> QORE_WINDOW_BLOCKS=17280 QORE_WINDOW_TXS=20 QORE_WINDOW_MAX_UQOR=4000000 pnpm window:agent open
npx tsx --env-file=.env.vendor scripts/window.ts register
QORE_WINDOW_TARGETS=<REGISTRY> QORE_WINDOW_BLOCKS=17280 QORE_WINDOW_TXS=10 QORE_WINDOW_MAX_UQOR=1000000 npx tsx --env-file=.env.vendor scripts/window.ts open

# 7. account rail: link the agent key with the selector-scoped rule
pnpm aa link

# 8. run it
pnpm guardian                      # needs .env + .env.agent
pnpm agent                         # needs .env.agent.hot
npx tsx --env-file=.env.vendor scripts/ops.ts submit 0.25 INV-001
```

PQ registration, windows and the account link are native-lane messages signed
with both keys (secp256k1 + ML-DSA-87), so they go through the repo scripts
rather than `cast`. `npx tsx --env-file=.env scripts/ops.ts vendor|deposit|pause|set-agent`
wraps the same vault calls as step 5.

On the demo host, the guardian and agent already run as systemd user services
(`sentinel-guardian`, `sentinel-agent`). Don't start a second copy; follow
them with `journalctl --user -u sentinel-agent -f`.

### Site and evidence

- `pnpm receipts:export` copies `logs/decisions.jsonl` to
  `dashboard/receipts.json`. `pnpm snapshot` refreshes
  `dashboard/chain-snapshot.json`, so serverless cold starts scan only the
  delta.
- **Vercel:** import the repo with no framework preset. `vercel.json` serves
  `web/` statically, runs `api/state.ts`, and ships the deployment file,
  receipts and snapshot with the function. No environment variables are
  required. `QORE_EVM_RPC` and `QORE_REST_URL` override the endpoints, and
  `SENTINEL_SCAN_CHUNKS` / `SENTINEL_SCAN_CONCURRENCY` /
  `SENTINEL_SCAN_BUDGET_MS` (defaults 12 / 4 / 10000) bound each scan.
- `npx tsx scripts/check-tx.ts <NATIVE_HASH>` prints a transaction's code and
  its abstract-account events.

## Disclaimer / Attribution

Sentinel is a hackathon project running on the `qorechain-diana` testnet. The
contracts have not been independently audited and are not production treasury
infrastructure. It was built for the QoreChain "Build Before Q-Day" developer
fest, Advanced Track A, with an AI coding assistant; [AI_USAGE.md](AI_USAGE.md)
records the division of labour. It uses `@qorechain/sdk`, `@qorechain/evm`,
viem and Foundry.

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
