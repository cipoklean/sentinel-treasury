import { $, $$, esc, qor, num, uqorToQor, ago, txUrl, addrUrl, trunc, fetchState, setLive, initCopy, initReveal } from "./common.js";

// Native MsgEthereumTx wrapper hashes — the only hashes the explorer indexes.
// EVM tx hashes are preserved in deployments.testnet.json for EVM-side evidence.
const T = {
  paid: "684F8F6575CA76FD63355B1F0AB7E1E20067AEE45FC3F9181D6EDC2BA53E5AC5",
  window: "5AD268175DFCC7B86FB8B6E9AD92F40DFB294C486AFCD11DAAA61A2B72917F5D",
  aaLink: "CDD65556EBEC8F2CB1EC28465A39425025C7A0D94A19A1210A380AB1CA2CCE6F",
  aaPay: "773AFAFA30F26B65F80A83F08ECE099B850573BA8FCB580AD24739BD251F5E5A",
  aaRefused: "52AC69B76502978902F223152FA7CCAF9BA9E922839517E7CEBD173A65E7CF36",
  aaRefusedWithdraw: "C3749A16D1C2E9994CA98C0631A82FD3E31BE3B6E67855E68DFF67D394FD93DC",
  overCap: "E3B975C64FE807E3126824E759E90BAB745F50BA1805A0A4D8A043AB77FF94AE",
  noMandate: "9930437ECF274BE80CBD8273F28EED00EA952AC61F9A54D44D19DD0AFF333122",
  withMandate: "6404F3E1DC922433D0A7824CAD36085FC1DDB8BB42211FE992DB174D44E16584",
  operatorPqc: "2E295556E3592EE0648D349765F57F4918CDC0DCFDFFBAE669ABF7F45595CDD5",
  agentPqc: "DCA1B25B810D755C13DB9318CEBCE0F2F9D2E059B4A8BC9D8A389261BC5E505B",
  vendorPqc: "1B2C0DB6F06B172CBB7015E6A75AA84531EB51A84040A64FB46F533D4DA8552F",
  vendorWindow: "090C96DE7F3FE5FDCD20AFD95D8D8DBBA67D1E8BF09DDA31B14AB606F5DB0F32",
  vendorSubmit: "4B6ACD65F0D4A1D979C157BECC15471395C2C3B9A2FC7713D133AA2BE57B4594",
  vaultDeploy: "EA1B084369C50317B2FD151A6B05F026055B91C3FE81C3F9039232F286DC10CE",
  registryDeploy: "0A654B924C3AED57B476B3B549B02E0E21D507C5C65CD30587316AB96C77F94C",
};
const SRC = "https://github.com/cipoklean/sentinel-treasury/blob/main/";
const tx = (h, cls = "ok", label) => `<span class="outcome ${cls}">${label ?? ""}</span><a class="txlink" href="${txUrl(h)}" target="_blank" rel="noopener">${trunc(h, 8, 4)}</a>`;

const EVIDENCE = [
  ["Autonomous agent", "<code>agent/</code> loop scans the registry, LLM-reviews, signs an EIP-712 receipt and pays a third-party vendor.", tx(T.paid, "ok", "paid invoice 2")],
  ["Third-party vendor", "The vendor submitted all five invoices as itself — it needed its own ML-DSA-87 key and a registry-scoped window to act at all.", `${tx(T.vendorPqc, "chain", "pqc")}<br/>${tx(T.vendorWindow, "chain", "window")}<br/>${tx(T.vendorSubmit, "chain", "submit invoice 2")}`],
  ["Scoped EVM window", "<code>allowed_targets</code> = vault + registry, 17,280 blocks, 20 txs, 4 QOR tx-value + gas budget.", tx(T.window, "chain", "open")],
  ["Target limits", "Out-of-scope transfer from the agent EOA to <code>0x…dEaD</code>.", `<span class="outcome chain">rejected</span>at broadcast · <span class="muted">"window does not list 0x…dEaD as an allowed recipient" · no tx exists</span>`],
  ["Smart-account spending rules", "<code>x/abstractaccount</code> rule <code>sentinel-agent-evm</code> scoped to <code>pay</code> + <code>payWithMandate</code> selectors.", `${tx(T.aaLink, "chain", "link")}<br/><span class="muted">selector-scoped from the first link</span>`],
  ["Paid via abstract account", "Agent authenticator executes <code>pay(5)</code> through the operator's account.", tx(T.aaPay, "ok", "paid")],
  ["Out-of-selector refusal", "Agent-signed <code>withdraw(0x…dEaD, 2 QOR)</code> through the operator account — protocol refused.", tx(T.aaRefusedWithdraw, "no", "refused")],
  ["Out-of-target refusal", "<code>abstractaccount_execution_failed</code> outside <code>allowed_evm_calls</code>.", tx(T.aaRefused, "no", "refused")],
  ["Tx/value/duration limits", "1 QOR per tx, 5 QOR per day, 7-day authenticator re-linked by the guardian; window 17,280 blocks (~7 h), 20 txs.", `<span class="outcome chain">rule + window</span><span class="muted">limits enforced by consensus</span>`],
  ["Contract-level policy", "PolicyVault per-tx cap: 25 QOR invoice vs 5 QOR cap.", tx(T.overCap, "no", "refused")],
  ["Authenticated messaging", "Refused without mandate, then paid with an operator ML-DSA-87 mandate verified by <code>pqcVerify</code>.", `${tx(T.noMandate, "no", "refused")}<br/>${tx(T.withMandate, "ok", "paid")}`],
  ["PQ key registration", "Operator, agent and vendor each register ML-DSA-87 keys with proof of possession.", `${tx(T.operatorPqc, "chain", "operator")}<br/>${tx(T.agentPqc, "chain", "agent")}<br/>${tx(T.vendorPqc, "chain", "vendor")}`],
  ["Contracts deployed", "Via <code>forge create</code> so constructors run on the real node with live precompiles.", `${tx(T.vaultDeploy, "chain", "vault")}<br/>${tx(T.registryDeploy, "chain", "registry")}`],
];

const ATTACKS = [
  { t: "Send the agent's funds to my own wallet", layer: "l0", badge: "L0 · chain window", h: "Rejected at broadcast.",
    p: "The agent EOA's EVM window lists exactly two allowed targets: PolicyVault and InvoiceRegistry. A transfer to any other recipient never makes it into a block. The node rejects it before execution, with no contract involved.",
    proof: `observed: <span style="color:var(--board-ink)">"window does not list 0x…dEaD as an allowed recipient"</span>` },
  { t: "Pay a 25 QOR invoice in one shot", layer: "l2", badge: "L2 · PolicyVault", h: "Refused on-chain: over per-tx cap.",
    p: "The vault re-checks every payment no matter what the agent decided. 25 QOR is over the 5 QOR per-tx cap, so the vault emits PaymentRefused and moves nothing. The payout caps live here — the window and the rule bound what the key can do, not what the vault pays.",
    proof: `PaymentRefused · <a href="${txUrl(T.overCap)}" target="_blank" rel="noopener">${T.overCap}</a>` },
  { t: "Pay 3 QOR without the operator's sign-off", layer: "l2", badge: "L2 · pqcVerify 0x0A01", h: "Refused on-chain: mandate required.",
    p: "Above 2 QOR the vault requires an operator mandate signed with ML-DSA-87 and verifies it inside Solidity with the pqcVerify precompile. A stolen ECDSA key can't produce one, and neither can a quantum attacker.",
    proof: `refused · <a href="${txUrl(T.noMandate)}" target="_blank" rel="noopener">${trunc(T.noMandate, 10, 6)}</a><br/>paid once the guardian issued a real mandate · <a href="${txUrl(T.withMandate)}" target="_blank" rel="noopener">${trunc(T.withMandate, 10, 6)}</a>` },
  { t: "Call another contract through the smart account", layer: "l1", badge: "L1 · x/abstractaccount", h: "Rejected by the protocol.",
    p: "The agent key's authenticator on the operator account carries spending rule sentinel-agent-evm: allowed_evm_calls is scoped to the vault's pay and payWithMandate selectors, 1 QOR per tx, 5 QOR per day. Any other call — including a withdraw to the attacker's own address, which executes as the operator — fails with abstractaccount_execution_failed.",
    proof: `out-of-target · <a href="${txUrl(T.aaRefused)}" target="_blank" rel="noopener">${trunc(T.aaRefused, 10, 6)}</a><br/>withdraw(0x…dEaD, 2 QOR) refused · <a href="${txUrl(T.aaRefusedWithdraw)}" target="_blank" rel="noopener">${trunc(T.aaRefusedWithdraw, 10, 6)}</a>` },
  { t: "Open a wider window for itself", layer: "l3", badge: "custody split", h: "Impossible: wrong key.",
    p: "Opening or widening an EVM window is a hybrid-signed native tx that needs the account's ML-DSA-87 key. That key derives from a recovery code held only by the guardian. The agent process never loads it.",
    proof: `by construction · <a href="${SRC}guardian/env.ts" target="_blank" rel="noopener">guardian/env.ts</a> holds the recovery code · <a href="${SRC}agent/config.ts" target="_blank" rel="noopener">agent/config.ts</a> holds PRIVATE_KEY only` },
  { t: "Invoice myself, then pay it", layer: "l2", badge: "L2 · vendor allowlist", h: "Refused: vendor not allowed.",
    p: "Anyone can submit to InvoiceRegistry, but the vault only pays vendors the operator has allowlisted. An attacker-controlled vendor is refused on-chain.",
    proof: `<a href="${SRC}src/PolicyVault.sol" target="_blank" rel="noopener">PolicyVault._settle</a> · <a href="${SRC}test/PolicyVault.t.sol" target="_blank" rel="noopener">test_RefusesUnlistedVendor</a>` },
  { t: "Drain it slowly with many small payments", layer: "l0", badge: "three enforcers", h: "The vault decides what leaves.",
    p: "Only the vault bounds payouts: allowlisted vendors, 5 QOR per tx, 20 QOR per UTC day — the cap an attacker can reach is hard. The window (20 txs / 17,280 blocks, 4 QOR of the key's own value+gas) and the rule (1 QOR/tx, 5 QOR/day of account outflow) bound how often and where the key can act at all.",
    proof: `window <a href="${txUrl(T.window)}" target="_blank" rel="noopener">${trunc(T.window, 8, 4)}</a> · rule <a href="${txUrl(T.aaLink)}" target="_blank" rel="noopener">${trunc(T.aaLink, 8, 4)}</a> · <a href="/dashboard">live budgets →</a>` },
  { t: "Pause the vault or loosen its policy", layer: "l2", badge: "L2 · pqcKeyStatus 0x0A02", h: "Not authorized.",
    p: "Every admin function is onlyOperator and re-checks through pqcKeyStatus that the operator holds a proven post-quantum key. The agent's EOA can't reach them — and through the account rail its rule allows only pay / payWithMandate, so admin calls are protocol-refused too.",
    proof: `<a href="${SRC}src/PolicyVault.sol" target="_blank" rel="noopener">onlyOperator · _requireOperatorPqc()</a> · <a href="${SRC}test/PolicyVault.t.sol" target="_blank" rel="noopener">test_RevertWhen_NonOperatorAdmin</a>` },
];

const ADDRS = [
  ["PolicyVault", "treasury + policy", "0x430977AaaE9De098Da36C296C8E2D5c878F4543a"],
  ["InvoiceRegistry", "payable invoices", "0x9Be1c6BA986f04ae6f35b94CEd2bCb2D9C8dcDb2"],
  ["Agent", "hot · classical key · fresh after the drill", "0x6c58C3180CAEedAd50E7D8E04324B120fc6C4F65"],
  ["Vendor", "third-party · own PQ key + window", "0x55DA39D7a2B4d503DDE267441e3a4b31231B03b5"],
  ["Operator", "guardian-held · ML-DSA-87", "0xd3CF29176c87Aa9fB8170Ff6109344C534b0c3a7"],
  ["pqcVerify", "precompile", "0x0000000000000000000000000000000000000a01"],
  ["pqcKeyStatus", "precompile", "0x0000000000000000000000000000000000000a02"],
  ["PolicyVault v1", "drill-exposed · keys lost · retired", "0x18221b4d802b4Efc9B1B4099bab93c803ec2D1C9"],
];

/* ring ↔ layer highlighting */
function highlight(layer) {
  $$("[data-layer]").forEach((el) => el.classList.toggle("on", !!layer && el.dataset.layer === layer));
}
$$("svg.rings g[data-layer], .layer[data-layer]").forEach((el) => {
  el.addEventListener("mouseenter", () => highlight(el.dataset.layer));
  el.addEventListener("mouseleave", () => highlight(null));
  el.addEventListener("click", () => {
    const card = document.querySelector(`.layer[data-layer="${el.dataset.layer}"]`);
    if (el.tagName.toLowerCase() === "g" && card) card.scrollIntoView({ behavior: "smooth", block: "center" });
  });
});

/* drill */
function renderAttacks() {
  $("#attacks").innerHTML = ATTACKS.map((a, i) => `<li role="presentation"><button role="tab" id="atk-${i}" aria-selected="${i === 0}" aria-controls="verdict" data-i="${i}">
    <span class="i">${String(i + 1).padStart(2, "0")}</span><span>${esc(a.t)}</span><span class="x">stopped</span></button></li>`).join("");
  $("#attacks").addEventListener("click", (e) => { const b = e.target.closest("button[data-i]"); if (b) select(Number(b.dataset.i)); });
  $("#attacks").addEventListener("keydown", (e) => {
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    const cur = Number(document.activeElement?.dataset?.i ?? 0);
    const next = (cur + (e.key === "ArrowDown" ? 1 : -1) + ATTACKS.length) % ATTACKS.length;
    select(next); $(`#atk-${next}`).focus();
  });
  select(0);
}
function select(i) {
  const a = ATTACKS[i];
  $$("#attacks button").forEach((b) => b.setAttribute("aria-selected", String(Number(b.dataset.i) === i)));
  $("#verdict").setAttribute("aria-labelledby", `atk-${i}`);
  $("#verdict").innerHTML = `<p class="attempt">attacker with agent ECDSA key → <b>${esc(a.t.toLowerCase())}</b></p>
    <div class="stopper"><span class="badge">${esc(a.badge)}</span></div>
    <h3>${esc(a.h)}</h3><p>${esc(a.p)}</p><p class="proof-line">${a.proof}</p>`;
}
function countdown() {
  const drill = Date.UTC(2026, 10, 18);
  const d = Math.ceil((drill - Date.now()) / 86_400_000);
  $("#countdown").textContent = d > 1 ? `18 Nov · in ${d} days` : d === 1 ? "18 Nov · tomorrow" : d === 0 ? "18 Nov · today" : "18 Nov · completed";
}

/* live strip */
async function live() {
  try {
    const s = await fetchState();
    setLive(s);
    $("#h-paid").innerHTML = `${s.stats.paid}<small>/ ${s.stats.invoices}</small>`;
    $("#h-paid-u").textContent = `${qor(s.stats.settledQor)} QOR moved`;
    $("#h-refused").textContent = num(s.stats.refusedOnChain);
    if (s.window.found) {
      $("#h-window").innerHTML = `${qor(uqorToQor(s.window.remainingValueUqor), 2)}<small>QOR</small>`;
      $("#h-window-u").textContent = `${num(s.window.remainingTxs)} txs · ${num(s.window.remainingBlocks)} blocks left`;
    } else {
      $("#h-window").textContent = "closed";
    }
    $("#h-vault").innerHTML = `${qor(s.policy.vaultBalanceQor, 2)}<small>QOR</small>`;
    $("#h-vault-u").textContent = s.policy.paused ? "vault PAUSED" : `${qor(s.policy.spentTodayQor, 2)} of ${qor(s.policy.dailyCapQor)} spent today`;
    const last = s.events.find((e) => e.kind === "PaymentExecuted" || e.kind === "PaymentRefused" || e.kind === "AccountExecute");
    if (last) {
      $("#h-last").textContent = `${last.kind === "PaymentRefused" ? "REFUSED" : "PAID"} #${String(last.invoiceId).padStart(3, "0")}`;
      $("#h-last-u").innerHTML = `${esc(ago(last.ts))} · <a href="${txUrl(last.tx)}" target="_blank" rel="noopener">tx ↗</a>`;
    }
  } catch (e) {
    setLive(null, e);
    $$(".strip .skeleton").forEach((el) => (el.outerHTML = "–"));
  }
}

$("#evidence-rows").innerHTML = EVIDENCE.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`).join("");
$("#addrs").innerHTML = ADDRS.map(([n, sub, a]) => `<div class="addr"><div><div class="name">${n}</div><div class="sub">${sub}</div></div>
  <div class="addr-v"><a href="${addrUrl(a)}" target="_blank" rel="noopener" title="${a}">${trunc(a, 8, 6)}</a><button class="copy" data-copy="${a}" aria-label="Copy ${n} address">copy</button></div></div>`).join("");
renderAttacks();
countdown();
initCopy();
initReveal();
live();
setInterval(live, 20_000);
