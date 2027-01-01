// ---------------------------------------------------------------------------
// The drafts review is a step of the root flow, and it never opens empty -
// zero-dependency, runs under tests/run.mjs.
//
// The application opens a review with its artifacts only at a review step of
// the root flow: its compiler reads the artifact-review marker only on the
// InputMessageNode steps of the root flow's nodes, and core's
// validator check that a review step with artifacts is a node of the top-level
// flow refuses a marked step anywhere else. So
// the generator hoists the drafting pack's review out of the drafting copy to
// the top level as drafts_review_gate (scripts/embedded-copies.json).
//
// The copy can stop before it drafts: when no approved recipient list reached
// it, or when the run has no usable campaign. Each stop states its reason in a
// message step of the copy and goes to the copy's end. The copy hands out its
// input check's verdict, and the root branches on it: only "present" (the copy
// drafted and filed the bodies) opens the review; any other verdict ends the
// run, so the review is never opened without bodies to review.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { FLOW_PATH, ROOT, gitBlobSha, serialize } from "../scripts/embedded-copies.mjs";

const oas = JSON.parse(readFileSync(path.join(ROOT, FLOW_PATH), "utf8"));
const refs = oas.$referenced_components;
const copy = refs["email-drafting-subflow"];
const inner = copy.$referenced_components;
const GATE = "drafts_review_gate";
const BRANCH = "drafts_outcome_branch";
const refOf = (node) => (node && typeof node === "object" ? node.$component_ref : undefined);
const control = (flow) => flow.control_flow_connections.map((e) => [refOf(e.from_node), refOf(e.to_node), e.from_branch ?? null]);

/** The root steps reachable from `from` along the root flow's control edges. */
function reachFrom(from) {
  const seen = new Set();
  const queue = [from];
  while (queue.length > 0) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const [f, t] of control(oas)) if (f === id) queue.push(t);
  }
  return seen;
}

/** Every component anywhere in the flow that carries the artifact-review marker. */
function marked(node, out = []) {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const v of node) marked(v, out);
    return out;
  }
  if (node.metadata?.cinatra?.artifactReview !== undefined) out.push(node.id);
  for (const v of Object.values(node)) marked(v, out);
  return out;
}

test("the drafts review is an InputMessageNode of the root flow and carries the artifact-review marker", () => {
  const gate = refs[GATE];
  assert.equal(gate.component_type, "InputMessageNode");
  assert.ok(oas.nodes.some((n) => refOf(n) === GATE), "the review is not listed in the root flow's nodes");
  assert.deepEqual(gate.metadata.cinatra.artifactReview, { targetsInput: "reviewTargets" });
  // The targets reach the step through its own surfaced input, fed by the drafting copy.
  assert.equal(gate.metadata.cinatra.surfaceGateInputs, true);
  assert.deepEqual(gate.inputs.map((i) => i.title), ["reviewTargets"]);
  assert.deepEqual(
    oas.data_flow_connections.filter((e) => refOf(e.destination_node) === GATE).map((e) => `${refOf(e.source_node)}.${e.source_output}`),
    ["drafts_flow.reviewTargets"],
  );
  // No other step anywhere carries the marker: none is left nested in a copy.
  assert.deepEqual(marked(oas), [GATE]);
  assert.equal(refs.drafts_flow.metadata.cinatra.gateSteps, undefined);
});

test("the copy hands out its input check's verdict, and the root branches on it", () => {
  const predicate = inner["email-drafting-agent__check_inputs_predicate"];
  // The verdicts the check writes: present, missing, no_campaign.
  assert.deepEqual([...predicate.template.matchAll(/%\}(\w+)\{%/g)].map((m) => m[1]), ["missing", "present", "no_campaign"]);
  assert.ok(copy.outputs.some((o) => o.title === "output"), "the copy does not hand out the verdict");
  assert.deepEqual(
    copy.data_flow_connections.filter((e) => refOf(e.destination_node) === "email-drafting-agent__end" && e.destination_input === "output").map((e) => `${refOf(e.source_node)}.${e.source_output}`),
    ["email-drafting-agent__check_inputs_predicate.output"],
  );
  const branch = refs[BRANCH];
  assert.equal(branch.component_type, "BranchingNode");
  assert.ok(oas.nodes.some((n) => refOf(n) === BRANCH));
  assert.deepEqual(branch.branches, ["default", "drafted"]);
  assert.deepEqual(branch.mapping, { present: "drafted" });
  assert.deepEqual(
    oas.data_flow_connections.filter((e) => refOf(e.destination_node) === BRANCH).map((e) => `${refOf(e.source_node)}.${e.source_output} -> ${e.destination_input}`),
    ["drafts_flow.output -> verdict"],
  );
  assert.deepEqual(control(oas).filter(([f]) => f === "drafts_flow"), [["drafts_flow", BRANCH, null]]);
  assert.deepEqual(control(oas).filter(([f]) => f === BRANCH).sort(), [
    [BRANCH, GATE, "drafted"],
    [BRANCH, "end", "default"],
  ]);
});

test("the two early-end paths state their reason and end the run without reaching the review", () => {
  const check = inner["email-drafting-agent__check_inputs"];
  const branch = refs[BRANCH];
  for (const [verdict, stop, reason] of [
    ["missing", "email-drafting-agent__inputs_missing", /no approved recipient list/],
    ["no_campaign", "email-drafting-agent__campaign_missing", /no usable campaign/],
  ]) {
    // Inside the copy: the verdict goes to its message step, which states the reason and goes to the copy's end.
    const innerBranch = check.mapping[verdict] ?? "default";
    const edge = control(copy).find(([f, , b]) => f === "email-drafting-agent__check_inputs" && b === innerBranch);
    assert.equal(edge[1], stop, verdict);
    assert.equal(inner[stop].component_type, "OutputMessageNode");
    assert.match(inner[stop].message, reason);
    assert.deepEqual(control(copy).filter(([f]) => f === stop).map(([, t]) => t), ["email-drafting-agent__end"]);
    // In the root: the verdict takes the default branch to the run's end; the review is not on that road.
    const outerBranch = branch.mapping[verdict] ?? "default";
    assert.equal(outerBranch, "default", verdict);
    const next = control(oas).find(([f, , b]) => f === BRANCH && b === outerBranch)[1];
    assert.equal(next, "end");
    assert.ok(!reachFrom(next).has(GATE), `${verdict} reaches the review`);
    assert.ok(!reachFrom(next).has("sender_flow"), `${verdict} reaches the delivery`);
  }
  // The review is entered on the drafted outcome only.
  assert.deepEqual(control(oas).filter(([, t]) => t === GATE), [[BRANCH, GATE, "drafted"]]);
});

test("the generator's --check passes on the committed flow", () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, "scripts", "embedded-copies.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /carries exactly the generated copies/);
});

// The other copies and the other hoisted steps are byte for byte what they were
// before the review moved to the root (cinatra-ai/email-outreach-agent main at
// 35d4a7b): the git blob of each one's serialization. The delivery copy is the
// one the delivery pack expects since its call to action is a hidden input with an empty default
// (cinatra-ai/email-delivery-agent 103bc7b, cinatra-ai/cinatra#5291); before that, its read became generic flow steps
// (cinatra-ai/email-delivery-agent cdfb6a5, cinatra-ai/cinatra#5107), and its filing
// became generic flow steps (cinatra-ai/email-delivery-agent eb87f0d,
// cinatra-ai/cinatra#5278); before, its blob was bc79b1975e7182bed9f4f151346ed2223d1cf386. The recipients copy is the
// one that starts after the list step and ends after the recipient fetch: the list step and then the recipients
// review moved to the root to be drawn from their declared choices (cinatra-ai/email-recipient-selection-agent
// dac0a65 and 5d8ce5c, cinatra-ai/cinatra#5291); before, its blobs were
// 19de8608a18f30a89b66b84fad3f903ef38d849a and e53906d0f1a5d197588322df1ef35c3d4afd0f04. The send is the delivery
// agent's send step at 242bdf9, which names no screen (cinatra-ai/cinatra#5649); before, its blob was
// 8870ec595b1451ddd999648fd8ed6bb8941a34f6. The recipients copy then took the declared agent id of its generate
// step, the agent's package slug (cinatra-ai/cinatra#6799); before, its blob was
// f39e9a42afe99f6d0fa4dad56cc5b598eba8d74b. Since each copy records its source and names its steps by the
// source's package name, the recipients copy is taken at version 0.1.9 (239063c) and the delivery copy at
// version 0.1.9 (3759766). The delivery copy and the send were then taken from the delivery flow with a test email
// in front of the send (cinatra-ai/cinatra#4860), which changed texts of both; before, their blobs were
// 3ff4df930c8a2960e5d5cd1d2098085c05e11575 and 5a8eb0b15acf5dea5485e94e49e0dbf8c497689a. The send card then named
// the address of the test email in place of the call to action, which changed texts of both; before, their blobs
// were f19cd4b98f0f0cd74a2c2390a3743645b2d0736f and f92cf77bd8490fbb1e1d2ffcec6227e3f4e09882.
// The delivery copy then names version 0.1.10 of its source; before, its blob was
// ff145d44822c229476ac30deb68fb335ce5affb3. The recipients copy is then taken at version 0.1.10 (43917d2), whose
// generate step names the package slug itself; before, its blob was 741d9509aaa6cca9ed738ccd3538016be228df43. It is
// then taken at version 0.1.11 (da5d722), which reads the list again after the review; before, its blob was
// f02a84bb5f7993499a5e53b87b07acc4d7ec6a82. It is then taken at version 0.1.12 (ee70da2), which leaves out a contact
// without an email address; before, its blob was bd239419b015730ac7071c05610020b3fcc7eb58.
// The send card then lost its row for the test email (cinatra-ai/cinatra#6808), which changed the send; before,
// its blob was dfe2155087e77d51458280a9f46fb43e409ee42c. It then took the campaign it is for (cinatra-ai/cinatra#6809);
// before, its blob was c1ae6184d7693e1d43cac86b7765b0e723eba03c.
test("moving the review changed no other copy and no other hoisted step", () => {
  const before = {
    "email-recipient-selection-subflow": "7aefb9445504bab10f2a07780cbbf5a788597705",
    "email-delivery-subflow": "b5007f99fe64714aa9a0b4960f19bbbebf5adc4a",
    send: "1742858f1832f7da5f12395cd60107ddebf69f8f",
    read_items_used: "7ffc8c39211a40a0ca5443a6fd00a3c64badfb32",
  };
  for (const [id, blob] of Object.entries(before)) assert.equal(gitBlobSha(serialize(refs[id])), blob, id);
});
