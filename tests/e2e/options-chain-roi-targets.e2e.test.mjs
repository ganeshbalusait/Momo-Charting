// Option chain ROI targets = the tagged strikes (2026-12-03, Ganesh: "we have high vol, high oi, strong oi like this
// why we cannot use the targets?"; he chose "Tagged strikes only"). On the fixture chain (options-fixtures.mjs:
// spot $100, call delta 0.5 - 0.04 x moneyness, so the call ENTRY is 108 at $0.90 and the put ENTRY 92 at $0.90),
// the ROI / Γ ROI columns show a % only on rows whose Strike cell carries a tag, before and past the entry.

import assert from "node:assert/strict";

import { PHONE, e2eTest, overflowsSideways, withApp } from "./harness.mjs";
import { CHAIN_READS, chartStorage } from "./options-fixtures.mjs";

// desktop: the chain column beside the chart; phone: the Options button opens the full chain (options-chain-panel spec)
const DESKTOP_CHAIN = "#charts-oi-option-chain";
const PHONE_CHAIN = '[data-testid="mobile-full-option-chain"]';
let OPEN = "";

async function openChain(page, phone) {
  const chain = phone ? PHONE_CHAIN : DESKTOP_CHAIN;
  OPEN = `${chain} .charts-oi-expiry-accordion .charts-oi-expiry-item.is-open`;
  if (phone) {
    await page.locator('[data-testid="charts-and-oi-view"]').waitFor({ state: "visible", timeout: 90_000 });
    await page.locator('[data-testid="mobile-primary-options"]').click();
  }
  await page.locator(chain).waitFor({ state: "visible", timeout: 90_000 });
  await page.locator(`${chain} > header`, { hasText: "Spot $100" }).waitFor({ timeout: 60_000 });
  await page.locator(`${chain} .charts-oi-chain-view-tabs[aria-label="Option chain view"] [role="tab"]`, { hasText: /^Chain$/ }).click();
  await page.locator(OPEN).first().waitFor({ state: "visible", timeout: 30_000 });
  await page.locator(`${OPEN} select[aria-label="Strikes displayed above and below ATM"]`).selectOption("all");
}

async function chainRows(page) {
  return page.locator(`${OPEN} tbody tr`).evaluateAll((trs) => trs.map((tr) => ({
    strike: Number(tr.querySelector(".tos-strike-alert b")?.textContent),
    tags: (tr.querySelector(".tos-strike-badges")?.textContent || "").trim(),
    callRoi: (tr.querySelector("td.call-roi")?.textContent || "").trim(),
    callGamma: (tr.querySelector("td.call-gamma-roi")?.textContent || "").trim(),
    putRoi: (tr.querySelector("td.put-roi")?.textContent || "").trim(),
    putGamma: (tr.querySelector("td.put-gamma-roi")?.textContent || "").trim(),
    callTitle: tr.querySelector("td.call-roi")?.getAttribute("title") || "",
  })));
}

for (const [name, viewport] of [["desktop", undefined], ["phone", PHONE]]) {
  e2eTest(`${name}: the chain's ROI shows only on tagged strikes, past the entry too`, async () => {
    await withApp({ view: "Charts & OI", viewport, storage: await chartStorage(), fakeReads: CHAIN_READS }, async (app) => {
      const page = app.page;
      await openChain(page, Boolean(viewport));
      await page.locator(`${OPEN} td.call-roi.is-entry`).waitFor({ timeout: 30_000 });
      const rows = await chainRows(page);
      const pct = /^-?\d+%$/;

      // the entries are unchanged
      assert.deepEqual(rows.filter((r) => r.callRoi === "ENTRY").map((r) => r.strike), [108]);
      assert.deepEqual(rows.filter((r) => r.putRoi === "ENTRY").map((r) => r.strike), [92]);
      // every % sits on a tagged strike on the trade side of the stock
      for (const r of rows) {
        for (const [cell, side] of [[r.callRoi, "call"], [r.callGamma, "call"], [r.putRoi, "put"], [r.putGamma, "put"]]) {
          if (!pct.test(cell)) continue;
          assert.ok(r.tags, `${side} % on untagged strike ${r.strike}`);
          assert.ok(side === "call" ? r.strike > 100 : r.strike < 100, `${side} % on the wrong side at ${r.strike}`);
        }
      }
      // tagged call strikes past the entry: ROI = the 108 call's intrinsic there / $0.90 entry - 1, and Γ ROI is shown
      const past = rows.filter((r) => r.tags && r.strike > 108);
      assert.ok(past.length > 0, "the fixture has tagged call strikes past the entry");
      for (const r of past) {
        assert.equal(r.callRoi, `${Math.round(((r.strike - 108) / 0.9 - 1) * 100)}%`, `ROI at ${r.strike}`);
        assert.match(r.callGamma, pct, `Γ ROI at ${r.strike}`);
        assert.match(r.callTitle, /worth at least .* \(intrinsic\)/);
      }
      // untagged call strikes between the stock and the entry no longer show a %
      const plainBefore = rows.filter((r) => !r.tags && r.strike > 100 && r.strike < 108);
      assert.ok(plainBefore.every((r) => r.callRoi === "" && r.callGamma === ""), "untagged strikes before the entry are blank");
      // 2026-12-03 "I see it now but color": an OI-tagged row painted its ROI cells pink / teal, so those targets
      // lost the ROI colors. Every ROI target reads yellow and every Γ ROI target blue, whatever the row's tag.
      const colors = await page.locator(`${OPEN} td.option-roi.is-target, ${OPEN} td.option-gamma-roi.is-gamma-target`)
        .evaluateAll((tds) => tds.map((td) => ({ gamma: td.classList.contains("option-gamma-roi"), oi: td.classList.contains("is-src-oi"),
          color: getComputedStyle(td).color, background: getComputedStyle(td).backgroundColor })));
      assert.ok(colors.some((c) => c.oi), "the fixture has a target on an OI-highlighted row");
      for (const c of colors) {
        assert.equal(c.color, c.gamma ? "rgb(121, 226, 255)" : "rgb(244, 215, 101)", JSON.stringify(c));
        assert.equal(c.background, c.gamma ? "rgba(69, 207, 255, 0.09)" : "rgba(243, 189, 55, 0.08)", JSON.stringify(c));
      }
      if (viewport) assert.equal(await overflowsSideways(page), false);
      assert.deepEqual(app.pageErrors, []);
    });
  });
}
