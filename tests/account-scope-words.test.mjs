// Account scope — the step this flow names, and the words it does not declare.
//
// The list-picker binding's `params` reach the host's renderer verbatim, so
// the question the step asks and the message a person reads when there is
// nothing to pick yet are declared on that binding and nowhere else
// (cinatra-ai/cinatra#3358). The email artifacts package declares the binding
// and ships the step's component; this package declares no binding of it, and
// the gate step in the service description keeps naming the renderer only.
//
// The binding's refresh value ("refresh") is the answer the embedded recipient
// selection flow reads as "read the lists again" (cinatra-ai/cinatra#3562).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const copies = JSON.parse(readFileSync(path.join(root, "scripts/embedded-copies.json"), "utf8"));

const LIST_PICKER_ID = "@cinatra-ai/email-outreach-agent:list-picker";
const REFRESH_VALUE = "refresh";
// The squash of cinatra-ai/email-recipient-selection-agent#51, which reads the
// CRM's lists before the account scope and declares the refresh branch.
const RECIPIENT_SELECTION_COMMIT = "0c0517fbb4855f23f24f23fe0f094d9026b99a41";

test("this package declares no binding of the account scope step", () => {
  assert.deepEqual(
    (pkg.cinatra.fieldRenderers ?? []).filter((r) => r.id === LIST_PICKER_ID),
    [],
    `the manifest declares "${LIST_PICKER_ID}", which the email artifacts package declares`,
  );
});

test("the embedded recipient selection copy is taken from the commit that reads the lists", () => {
  const group = copies.find((g) => g.copyId === "email-recipient-selection-subflow");
  assert.ok(group, "the declared list carries no recipient selection copy");
  assert.equal(group.commit, RECIPIENT_SELECTION_COMMIT);
});

test("the refresh value is the answer the embedded branch reads as a re-read", () => {
  const copy = oas.$referenced_components?.["email-recipient-selection-subflow"];
  const branch = copy?.$referenced_components?.["recipients-scope_branch"];
  assert.equal(branch?.component_type, "BranchingNode", "the embedded copy has no branch after the account scope");
  assert.deepEqual(branch.mapping, { [REFRESH_VALUE]: "refresh" });
  const reRead = copy.control_flow_connections.filter(
    (e) => e.from_node?.$component_ref === "recipients-scope_branch" && e.from_branch === "refresh",
  );
  assert.deepEqual(
    reRead.map((e) => e.to_node?.$component_ref),
    ["recipients-fetch_lists"],
    "the refresh branch does not go back to the list read",
  );
});

test("the gate step names the renderer and declares no words of its own", () => {
  const gateSteps = oas.$referenced_components?.recipients_flow?.metadata?.cinatra?.gateSteps;
  assert.ok(Array.isArray(gateSteps), "recipients_flow stopped declaring its gate steps");
  const steps = gateSteps.filter((n) => n.name === "Account scope");
  assert.equal(steps.length, 1, "expected exactly one Account scope gate step");
  const [step] = steps;
  assert.equal(step.renderer, LIST_PICKER_ID);
  assert.equal(step.gateCount, 1);
  assert.equal(step.hitlOwnedBy, "self");
  assert.ok(!("question" in step), "the gate step declares a question of its own");
  assert.ok(!("emptyState" in step), "the gate step declares an empty-state message of its own");
});
