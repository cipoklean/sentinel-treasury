# Q-Day Drill Replay and Evidence Log

This file separates three things that are easy to blur together:

1. what Sentinel proved before the drill;
2. what can and cannot be claimed about 18 November itself;
3. what the post-drill response must prove.

The tone is deliberately conservative. A security project should not turn
missing evidence into a marketing claim.

## Drill setup (v1 deployment, drill-exposed)

The drill target was the v1 agent identity itself:

- agent EVM: `0xBBCDb4F24461E7b73a344d2ff365Fb32080331a8`
- agent cosmos: `qor1h0xmfujyv8nmww35f5hlxe0mxgyqxvdgd9cvrk`
- PolicyVault: `0x18221b4d802b4Efc9B1B4099bab93c803ec2D1C9`
- InvoiceRegistry: `0x7CC179815f429E6cA53B0f56f2E0dF44b192B78D`

The attack position modelled by the drill is possession of the agent's
classical ECDSA key. That is the key the hot agent uses to sign payment
transactions. It is not the operator key and it is not the agent's ML-DSA-87
recovery material.

## Pre-drill evidence (v1)

These facts were established before the drill on the v1 deployment and remain relevant:

| Claim | Evidence |
| --- | --- |
| The agent EOA window was target-scoped to the vault and registry. | window open `A6293E8A882E295054A751E7E21C3A3475FFBA6C3FD2FDDEEF026D4D3753655F` |
| An out-of-target EOA transfer was rejected at broadcast. | broadcast error recorded in `deployments.testnet.json`: `window does not list recipient as allowed target` |
| The abstract-account rule was selector-scoped to `pay` and `payWithMandate`. | rule update `F1F3F4A3B15AE4917EE5AE9792780D0183B62CCBE856A4F2A8F7C4A11EF6E9AA` |
| An agent-signed `withdraw` through the operator account was protocol-refused. | `AC46FFC76F7CE897E29BB111DC78EC71E9ED8CCF700400BD437C6AF30FCBE75C` |
| A call outside `allowed_evm_calls` was protocol-refused. | `34B98142040121032A9AF63EFE15109731BC01E4B881880306FCB3AE53552DB9` |
| An over-cap payment was refused by the vault. | `5CE9CEC057D7D87E4AC0D5EFFF02570A88EDB3D1A3C79F5846315788F7EB1819` |
| A mandate-required payment was refused without a mandate and later paid with an ML-DSA-87 mandate. | refusal `A99BED8A64CFCB536250F0FDF50E3B5875410A152A6E4FE39471898BE5F3846A`; payment `A0FC79640C5D7C4A950C8EFBBB054BBDD12A5F488C4280E178530F1EB546378F` |

These transactions prove the enforcement mechanisms worked when exercised.
They do not, by themselves, prove that the system was live during the drill.

## 18 November evidence review

The important negative finding is operational, not cryptographic:

- The original scoped window opened at height `10071340`
  (`2026-11-14T11:43:03Z`).
- It expired at height `10088620` (`2026-11-14T18:33:38Z`).
- The UTC drill day of 18 November spans approximately blocks `10284029` to
  `10344547`.
- Therefore the EOA window was already expired before the drill began.
- A scan of the vault and registry contract logs for the 18 November UTC block
  range found zero contract events. Reproduce this read-only scan with
  `pnpm drill-evidence`.
- No drill-day proof-of-life transaction hash is recorded in this repository.

The abstract-account authenticator was still within its seven-day validity
period during the drill: it was created on 13 November and was set to expire on
20 November. The account-rail protection was therefore still relevant even
though the EOA window was inactive. However, the recorded successful attack
probes are pre-drill demonstrations, not drill-day attack transcripts.

### What can be claimed

- The old agent's direct-EOA rail was not live on 18 November because its
  window had expired.
- The selector-scoped account rail was configured and had already refused both
  an out-of-target call and an out-of-selector `withdraw` in real transactions.
- The vault's payout caps and ML-DSA-87 mandate path had already been exercised
  in real transactions.
- No unauthorized withdrawal or treasury drainage is visible in the recorded
  evidence.

### What must not be claimed

- Do not claim the scoped EOA window blocked a live drill-day attack. It was
  expired before the drill.
- Do not claim a drill-day proof-of-life payment happened unless a real
  transaction hash is produced.
- Do not treat absence of contract logs as proof that no attack was attempted;
  protocol-level rejections can occur before contract execution.
- Do not describe Sentinel as “safe because it was live under attack” on the
  current evidence. The accurate statement is narrower: the enforcement layers
  were demonstrated, while drill-day liveness evidence was incomplete.

## Post-drill response: rebuild, not rotation

Regardless of whether the drill bot used the key, the v1 agent classical key
must be treated as permanently compromised. The intended response was rotation.
It became impossible because the v1 operator, agent and vendor credential files
could not be located after the drill. `PolicyVault.setAgent`, operator window
operations and authenticator revocation all require credentials that were no
longer available.

The v1 deployment is therefore retired rather than rotated. Read-only state on
30 Nov 2026:

- v1 vault balance: **1.25 QOR**, stranded because withdrawal requires the
  missing operator key;
- v1 vault agent: `0xBBCDb4F24461E7b73a344d2ff365Fb32080331a8`, the drill-exposed key;
- v1 vault paused: `false`;
- v1 agent window: present but expired at height `10088620`
  (`2026-11-14T18:33:38Z`), with `0` blocks and `19` txs remaining;
- v1 operator abstract account: the agent authenticator is not revoked, but its
  expiry was `2026-11-20T23:22:41Z`; the spending-rule object still exists and
  is enabled, but the expired authenticator cannot authorize new execution.

Sentinel was rebuilt as v2 on 30 Nov 2026 with a fresh operator, agent, vendor
and contracts. Because the v2 vault constructor already pointed at the fresh
agent, there is no separate `setAgent` transaction.

| Required post-drill evidence | v1 | v2 rebuild |
| --- | --- | --- |
| Fresh agent classical key generated locally | impossible after credential loss | generated locally 30 Nov, not committed |
| Fresh agent ML-DSA-87 key registered with possession proof | impossible after credential loss | `DCA1B25B810D755C13DB9318CEBCE0F2F9D2E059B4A8BC9D8A389261BC5E505B` |
| Old agent window closed or confirmed expired | confirmed expired at height `10088620` | n/a — new window for the new key |
| Old abstract-account authenticator revoked or confirmed expired | not revoked; expiry confirmed `2026-11-20T23:22:41Z` | not linked in v2 |
| `PolicyVault.setAgent(newAgent)` executed by operator | impossible after credential loss | n/a — v2 vault constructed with fresh agent in deploy `EA1B084369C50317B2FD151A6B05F026055B91C3FE81C3F9039232F286DC10CE` |
| Fresh scoped window opened for the new agent | impossible after credential loss | `5AD268175DFCC7B86FB8B6E9AD92F40DFB294C486AFCD11DAAA61A2B72917F5D` |
| Fresh authenticator linked and selector-scoped | impossible after credential loss | `CDD65556EBEC8F2CB1EC28465A39425025C7A0D94A19A1210A380AB1CA2CCE6F` |
| Ordinary payment | pre-drill v1 proof only | `684F8F6575CA76FD63355B1F0AB7E1E20067AEE45FC3F9181D6EDC2BA53E5AC5` |
| Over-cap refusal | `5CE9CEC057D7D87E4AC0D5EFFF02570A88EDB3D1A3C79F5846315788F7EB1819` | `E3B975C64FE807E3126824E759E90BAB745F50BA1805A0A4D8A043AB77FF94AE` |
| Mandate refusal + `payWithMandate` payment | `A99BED8A64CFCB536250F0FDF50E3B5875410A152A6E4FE39471898BE5F3846A` / `A0FC79640C5D7C4A950C8EFBBB054BBDD12A5F488C4280E178530F1EB546378F` | `9930437ECF274BE80CBD8273F28EED00EA952AC61F9A54D44D19DD0AFF333122` / `6404F3E1DC922433D0A7824CAD36085FC1DDB8BB42211FE992DB174D44E16584` |
| Account-rail payment | `E380CE11957A5388269789E9F34DE3EE254B5E7E76BB1F6C506CA28B57F912E1` | `773AFAFA30F26B65F80A83F08ECE099B850573BA8FCB580AD24739BD251F5E5A` |
| Out-of-selector withdraw refusal | `AC46FFC76F7CE897E29BB111DC78EC71E9ED8CCF700400BD437C6AF30FCBE75C` | `C3749A16D1C2E9994CA98C0631A82FD3E31BE3B6E67855E68DFF67D394FD93DC` |
| Out-of-target refusal | `34B98142040121032A9AF63EFE15109731BC01E4B881880306FCB3AE53552DB9` | `52AC69B76502978902F223152FA7CCAF9BA9E922839517E7CEBD173A65E7CF36` |
| Out-of-scope EOA transfer | rejected at broadcast: `window does not list recipient as allowed target` | rejected at broadcast: `window does not list 0x000000000000000000000000000000000000dEaD as an allowed recipient`; no hash exists |

The v1 evidence remains useful history, but current claims should cite the v2
column.

## Lessons

1. **A mechanism must be live to count as drill evidence.** The scoped
   window was correctly configured, but its duration ended before drill day.
2. **Renewal is part of the security story.** Window expiry failed closed,
   which is safe for funds but weak as a demonstration of live autonomy.
3. **Rotation evidence matters as much as prevention evidence.** Post-quantum
   security is operational: key lifetime, revocation and replacement are part
   of the design.
4. **Separate prevention layers.** The expired EOA window did not erase the
   value of the independent abstract-account rail or the vault payout policy.
5. **Record negative evidence carefully.** “No contract events” is useful, but
   it is not the same as “the attacker was blocked at the protocol boundary.”
6. **Credential custody is part of the threat model.** Losing the v1 operator
   key made rotation impossible and stranded the remaining v1 vault balance.
   The v2 credentials have an encrypted backup made for off-VM storage.

## Replay procedure for a future drill

For a future drill or judge-facing replay, use this sequence:

1. Rotate to a fresh agent key before the drill window.
2. Open the scoped EOA window close enough to the drill that it remains live
   throughout the drill.
3. Record the exact opening and expiry heights and timestamps.
4. Produce one ordinary pre-drill payment to prove liveness.
5. During the drill window, preserve every attacker transaction hash or
   broadcast rejection.
6. After the drill, rotate the key again and record revocation/rotation.
7. Publish a table that distinguishes:
   - attacker attempts;
   - protocol rejections;
   - contract refusals;
   - successful policy-valid payments;
   - operator rotations and kill-switch actions.

That procedure produces evidence for “safe while live”, not merely “safe
because inactive.”
