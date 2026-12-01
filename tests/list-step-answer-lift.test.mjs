// The account scope gate's answer is the host's lift of the list step's write
// (cinatra-ai/cinatra#3562).
//
// The list step is drawn by the component the email artifacts package ships
// for the `@cinatra-ai/email-outreach-agent:list-picker` binding. Each tick or
// untick writes `{ listIds, listNames }`. This suite reproduces the host's lift
// of that write into the gate's answer and checks the lifted answer against the
// gate and the generation step in cinatra/oas.json, which this package holds.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const OAS = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));

// THE HOST'S LIFT, AS A COPY OF ITS CONTRACT (finding: "the renderer emits
// { listIds, listNames } and not the gate's string scope with type: "list"").
//
// What this proves, and what it does not. The step's component writes
// `{ listIds, listNames }`; the gate's answer is what the host makes of it on
// Continue. This package cannot import the host (an extension never imports
// it), so it cannot test against the host's real code. The fixture below is a
// hand copy of the several-picks branch of `liftRendererApprovalNote` in
// cinatra-ai/cinatra packages/agents/src/hitl-gate-submit.ts (with its
// `isUsableListId`) and of the resume-text choice in
// packages/agents/src/review-task-actions.ts (the note is the resume text),
// as they read at cinatra-ai/cinatra main 074655082f6f (hitl-gate-submit.ts last
// changed in fa2332384). It proves that the component's writes fit that
// copy, nothing more: a later change in the host is not seen here. The real
// path is tested in the host: cinatra-ai/cinatra#4797's
// packages/agents/src/__tests__/agentic-run-panel.list-step-refresh-3562.test.tsx
// ("the prop reaches a pack-shipped component through the registry"), with the
// stepper and standalone-card tests beside it, resolves a pack-shipped
// component through the real field renderer registry.
function hostLiftListPicker(buffered, now) {
  const isUsableListId = (id) => typeof id === "string" && id.trim().length > 0;
  const ticked = buffered.listIds;
  if (Array.isArray(ticked)) {
    const names = buffered.listNames;
    const listIds = [];
    const listNames = [];
    ticked.forEach((id, index) => {
      if (!isUsableListId(id) || listIds.includes(id)) return;
      listIds.push(id);
      const name = Array.isArray(names) ? names[index] : undefined;
      listNames.push(typeof name === "string" ? name : "");
    });
    if (listIds.length > 0) {
      return { approvalNote: JSON.stringify({ type: "list", listIds, listNames, snapshotAt: now }) };
    }
  }
  return null; // the host's single-pick fallback is not this step's shape
}

/** Every node of the embedded flows, by id. */
function nodesById() {
  const byId = new Map();
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    if (typeof node.id === "string" && typeof node.component_type === "string") byId.set(node.id, node);
    Object.values(node).forEach(walk);
  };
  walk(OAS);
  return byId;
}

/** The generation step's Step 1 reading of `accountScope`, as its prompt states it. */
function generationAcceptsScope(accountScope) {
  let scope;
  try {
    scope = JSON.parse(accountScope);
  } catch {
    return false;
  }
  if (scope === null || typeof scope !== "object" || Array.isArray(scope)) return false;
  if (scope.type !== "list") return false;
  const ids = Array.isArray(scope.listIds) ? scope.listIds : typeof scope.listId === "string" ? [scope.listId] : [];
  return ids.length > 0;
}

describe("the gate's answer is the host's lift of the list step's write", () => {
  const nodes = nodesById();
  const gate = nodes.get("recipients-scope_gate");
  const branch = nodes.get("recipients-scope_branch");
  const generate = nodes.get("recipients-generate");

  it("the flow declares the gate, its branch and the generation step this suite reads", () => {
    assert.ok(gate && branch && generate);
    assert.deepEqual(gate.outputs, [{ title: "accountScope", type: "string" }]);
    assert.equal(gate.metadata.cinatra.inputRenderers.accountScope, "@cinatra-ai/email-outreach-agent:list-picker");
    assert.match(generate.data.system, /ONLY type='list' is supported/);
    assert.match(generate.data.system, /`listIds`/);
  });

  it("two ticks lift to a string the gate takes and the generation accepts as type list", () => {
    const write = { listIds: ["view-b", "view-a"], listNames: ["Trade fair leads", "Customers in Berlin"] };
    const lift = hostLiftListPicker(write, "2026-11-24T00:00:00.000Z");
    assert.ok(lift, "the host lifts nothing from the step's write");
    const answer = lift.approvalNote;
    assert.equal(typeof answer, "string", "the gate declares accountScope as a string");
    assert.deepEqual(JSON.parse(answer), {
      type: "list",
      listIds: ["view-b", "view-a"],
      listNames: ["Trade fair leads", "Customers in Berlin"],
      snapshotAt: "2026-11-24T00:00:00.000Z",
    });
    assert.equal(generationAcceptsScope(answer), true);
    assert.equal(Object.hasOwn(branch.mapping, answer), false, "a pick would take the refresh branch");
  });

  it("the raw write, unlifted, is not an answer the generation accepts", () => {
    assert.equal(generationAcceptsScope(JSON.stringify({ listIds: ["view-a"], listNames: ["A"] })), false);
  });
});
