// ---------------------------------------------------------------------------
// A recipient left out at the review is not drafted, filed or mailed —
// zero-dependency but for the jq command line tool, runs under tests/run.mjs.
// cinatra-ai/cinatra#3089, cinatra-ai/cinatra#5291.
//
// The recipients review is a gate of the root flow that declares a choice: the
// person ticks the recipients the run should leave out. Generic steps of the
// recipient selection agent's own flow, hoisted with the gate to the outreach
// flow's top level, apply the answer: a read of the list the recipient fetch
// saved builds the rows, a jq step keeps the recipients not ticked, and the
// host's objects_update writes them onto the SAME stored object. Drafting,
// recipient filing and the send all read that object through
// `confirmedRecipientsRef`, so they see the kept list only if the write ran
// before them.
//
// This suite runs the outreach flow as declared in cinatra/oas.json, from the
// recipients copy to the step after the review (its steps in control order,
// each step's inputs from its data edges, a declared default where no step on
// the path wrote the value), with:
//   - a stand-in for the recipient fetch inside the copy, which saves the
//     recipients object for this run,
//   - the template steps rendered in the one slot form they use (a value
//     through tojson, every backtick written as `), and the extract steps'
//     jq programs run with the jq command line tool (a program error or null
//     leaves the output at its default, as the runtime does),
//   - the host's objects_read: one object of this run, answered with its type,
//     data and version, any other refused (the objects port's lineage rule),
//   - the host's objects_update: the patch arrives as JSON text, which the
//     passthrough's objects_update seam parses into a plain object (anything
//     else is refused), and only a matching version allows a merge onto the
//     stored data; an empty patch writes nothing,
//   - the host's run_refuse: the step fails and the run ends with the sentence,
//   - the review's answer as the person's input, in the shape the application
//     sends for a choice: {"selected":[{"id","title"}]}, the ticked rows.
// Then it follows `confirmedRecipientsRef` into the drafting and delivery copies
// and reads what each of their steps would read.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oasRaw = readFileSync(path.join(root, "cinatra/oas.json"), "utf8");
const oas = JSON.parse(oasRaw);
const manifestRaw = readFileSync(path.join(root, "package.json"), "utf8");
const refs = oas.$referenced_components;

const RECIPIENTS_TYPE = "@cinatra-ai/campaigns:recipients";
const RUN_ID = "run-1";
const LIST_ID = "obj-recipients-1";
const GATE = "review_gate";

const ROWS = [
  { contactId: "c-1", name: "Ada Example", title: "", email: "ada@example.com", accountId: "a-1", accountName: "Example One" },
  { contactId: "c-2", name: "Ben Example", title: "", email: "ben@example.com", accountId: "a-2", accountName: "Example Two" },
  { contactId: "c-3", name: "Cy Example", title: "", email: "cy@example.com", accountId: "a-3", accountName: "Example Three" },
];

const refOf = (n) => n?.$component_ref;

/** The answer the application sends for the review's choice: the ticked rows. */
function ticked(...ids) {
  return JSON.stringify({ selected: ids.map((id) => ({ id, title: ROWS.find((r) => r.contactId === id)?.name ?? id })) });
}

// --- the runtime's steps -------------------------------------------------------

/** The slot form the template steps use: a value as JSON, every backtick escaped. */
const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

function renderTemplate(step, inputs) {
  const rest = step.template.replace(TEMPLATE_SLOT, "");
  if (/\{\{|\{%|\{#/.test(rest)) throw new Error(`${step.id}: a template form this trace does not render`);
  return step.template.replace(TEMPLATE_SLOT, (_, name) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`${step.id}: the slot ${name} has no input`);
    return JSON.stringify(inputs[name] ?? null).replace(/`/g, "\\u0060");
  });
}

function extract(step, text) {
  JSON.parse(text);
  const outputs = {};
  for (const output of step.outputs) {
    let answer = null;
    try {
      answer = JSON.parse(
        execFileSync("jq", ["-c", step.output_values[output.title]], { input: text, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
      );
    } catch {
      answer = null;
    }
    outputs[output.title] = answer === null ? output.default : answer;
  }
  return outputs;
}

/** Fills every `{{ name }}` slot of the strings in `value`, once; a missing input throws (StrictUndefined). */
function fill(value, inputs) {
  if (typeof value === "string") {
    const rest = value.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, "");
    if (/\{\{|\{%|\{#/.test(rest)) throw new Error(`a call-data form this trace does not render: ${value}`);
    return value.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_, name) => {
      if (!Object.hasOwn(inputs, name)) throw new Error(`the slot ${name} has no input`);
      return String(inputs[name]);
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, inputs));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, inputs)]));
  return value;
}

/** The passthrough's objects_update seam, as cinatra src/app/api/agents/passthrough/objects-update-seam.ts reads it. */
function shapeObjectsUpdateInput(raw) {
  const plain = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  if (raw.data === undefined || plain(raw.data)) return raw;
  if (typeof raw.data !== "string") throw new Error("objects_update input.data must be a plain JSON object");
  const parsed = JSON.parse(raw.data);
  if (!plain(parsed)) throw new Error("objects_update input.data must be a plain JSON object");
  return { ...raw, data: parsed };
}

/** The host's answer to one passthrough call of the run. */
function host(world, tool, input, agentRunId) {
  assert.equal(agentRunId, RUN_ID, `${tool} is not called for this run`);
  if (tool === "objects_read") {
    const row = world.store.get(input.objectId);
    if (!row || row.runId !== RUN_ID) throw new Error(`objects_read: ${input.objectId} is not an object of this run`);
    const answer = { objectId: input.objectId, type: row.type, data: row.data };
    if (row.version !== undefined) answer.version = row.version;
    return answer;
  }
  if (tool === "objects_update") {
    const shaped = shapeObjectsUpdateInput(input);
    const row = world.store.get(shaped.objectId);
    assert.ok(row && row.runId === RUN_ID, `objects_update: ${shaped.objectId} is not an object of this run`);
    world.beforeWrite?.(row);
    if (Number(shaped.expectedVersion) !== row.version) throw new Error("objects_update: stale version");
    if (Object.keys(shaped.data ?? {}).length > 0) {
      row.data = { ...row.data, ...shaped.data };
      row.version++;
      world.writes.push(shaped.objectId);
    }
    return { ok: true, changeSetId: "cs-1" };
  }
  assert.fail(`the run calls ${tool}, which this suite does not model`);
}

/** The inputs a step consumes: an end names them under outputs, a flow step takes its subflow's. */
function consumed(step) {
  if (step.component_type === "EndNode") return step.outputs ?? [];
  if (step.component_type === "FlowNode") return refs[refOf(step.subflow)].inputs ?? [];
  return step.inputs ?? [];
}

/**
 * Runs `flow` from `fromId` until a step of `stopAt`; returns where it stopped and what it saw. Each input is the
 * value a step already run on this path wrote over a data edge, else its declared default; a step with neither is
 * an error (the runtime refuses to mount such a flow).
 */
function run(world, flow, fromId, values, stopAt) {
  const steps = flow.$referenced_components;
  const inputsOf = (id) => {
    const out = {};
    for (const descriptor of consumed(steps[id])) {
      const edge = flow.data_flow_connections.find((e) => refOf(e.destination_node) === id && e.destination_input === descriptor.title);
      const key = edge ? `${refOf(edge.source_node)}.${edge.source_output}` : null;
      if (key && values.has(key)) out[descriptor.title] = values.get(key);
      else if (Object.hasOwn(descriptor, "default")) out[descriptor.title] = descriptor.default;
      else if (steps[id].component_type !== "StartNode") assert.fail(`${id}.${descriptor.title} has no value on this path`);
    }
    return out;
  };
  let id = fromId;
  for (let guard = 0; guard < 100; guard++) {
    if (stopAt.includes(id)) return { at: id, inputs: inputsOf(id) };
    const step = steps[id];
    assert.ok(step, `no step ${id}`);
    world.visited.push(id);
    const inputs = inputsOf(id);
    let outputs = {};
    if (step.component_type === "StartNode") {
      outputs = Object.fromEntries(step.inputs.map((i) => [i.title, world.copyInputs[i.title] ?? i.default ?? null]));
    } else if (step.component_type === "FlowNode") {
      const subflow = refs[refOf(step.subflow)];
      const start = refOf(subflow.start_node);
      const inner = run({ ...world, copyInputs: inputs }, subflow, start, new Map(), Object.keys(subflow.$referenced_components).filter((k) => subflow.$referenced_components[k].component_type === "EndNode"));
      outputs = inner.inputs;
      world.copyEnd = inner.inputs;
    } else if (step.component_type === "ApiNode" && id === "email-recipient-selection-agent__generate") {
      if (world.saved !== false) {
        world.store.set(LIST_ID, { runId: RUN_ID, version: 1, type: world.listType ?? RECIPIENTS_TYPE, data: world.listData ?? { confirmedRecipients: world.rows.map((r) => ({ ...r })) } });
      }
      outputs = { confirmedRecipientsRef: world.saved === false ? "" : LIST_ID, recipientCount: world.rows.length, confirmedRecipients: world.rows };
    } else if (step.component_type === "ApiNode") {
      const data = fill(step.data, inputs);
      if (data.tool === "run_refuse") {
        world.refused = data.input.sentence;
        return { at: id, refused: data.input.sentence };
      }
      let answer;
      try {
        answer = host(world, data.tool, data.input, data.agent_run_id);
      } catch (error) {
        if (error instanceof assert.AssertionError) throw error;
        return { at: id, failed: error.message };
      }
      for (const o of step.outputs ?? []) outputs[o.title] = Object.hasOwn(answer, o.title) ? answer[o.title] : o.default;
    } else if (step.component_type === "PluginTemplateNode") {
      outputs = { output: renderTemplate(step, inputs) };
    } else if (step.component_type === "PluginExtractNode") {
      outputs = extract(step, inputs.text);
    } else if (step.component_type === "InputMessageNode") {
      assert.equal(id, GATE, `the run pauses at ${id}`);
      world.shown = inputs;
      world.duringReview?.(world.store.get(LIST_ID));
      assert.ok(typeof world.answer === "string", "the review is shown, but this case gives no answer");
      outputs = { userResponse: world.answer };
    } else if (step.component_type === "OutputMessageNode") {
      world.messages.push({ id, inputs });
    } else if (step.component_type === "BranchingNode") {
      // The branch follows its mapping for the value it reads, else its default edge.
    } else {
      assert.fail(`step ${id} (${step.component_type}) is not modelled by this suite`);
    }
    for (const [k, v] of Object.entries(outputs)) values.set(`${id}.${k}`, v);
    let next = flow.control_flow_connections.filter((e) => refOf(e.from_node) === id);
    if (step.component_type === "BranchingNode") {
      const [read] = step.inputs ?? [];
      const value = read ? inputs[read.title] : undefined;
      const branch = (typeof value === "string" && step.mapping?.[value]) || "default";
      next = next.filter((e) => (e.from_branch ?? "default") === branch);
    }
    assert.equal(next.length, 1, `step ${id} has ${next.length} next steps`);
    id = refOf(next[0].to_node);
  }
  assert.fail("the run does not reach a step after the review");
}

/** The outreach from its recipients copy to the step after the review (or the end of a refused run). */
const STOPS = ["recipient_limit_check", "end", "context_offeringContext", "drafts_flow"];

/** The values the steps before the copy wrote: the run, the campaign and the person's lists. */
const before = () =>
  new Map([
    ["start.cinatra_run_id", RUN_ID],
    ["context_setup.campaignId", "campaign-1"],
    ["scope_gate.accountScope", JSON.stringify({ selected: [{ id: "list-1", title: "List one" }] })],
  ]);

function runReview({ rows = ROWS, answer, saved, listType, listData, duringReview, beforeWrite } = {}) {
  const world = { store: new Map(), writes: [], visited: [], messages: [], rows, answer, saved, listType, listData, duringReview, beforeWrite, copyInputs: {} };
  return { ...run(world, oas, "recipients_flow", before(), STOPS), world };
}

/** The same, but the saved list is an object of another run when it is read. */
function runForeign() {
  const world = { store: new Map(), writes: [], visited: [], messages: [], rows: ROWS, answer: ticked("c-2"), copyInputs: {} };
  const realSet = world.store.set.bind(world.store);
  world.store.set = (k, v) => realSet(k, { ...v, runId: "run-other" });
  return { ...run(world, oas, "recipients_flow", before(), STOPS), world };
}

/** The recipients ref a step of a later copy reads, followed edge by edge from the recipients copy. */
function refReadBy(flowNodeId, stepId, input, recipientsEnd) {
  const into = oas.data_flow_connections.filter(
    (e) => refOf(e.destination_node) === flowNodeId && refOf(e.source_node) === "recipients_flow",
  );
  assert.equal(into.length, 1, `${flowNodeId} is not fed one value of the recipients copy`);
  const subflow = refs[refOf(refs[flowNodeId].subflow)];
  const start = Object.keys(subflow.$referenced_components).find((k) => subflow.$referenced_components[k].component_type === "StartNode");
  const edge = subflow.data_flow_connections.find(
    (e) =>
      refOf(e.source_node) === start &&
      e.source_output === into[0].destination_input &&
      refOf(e.destination_node) === stepId &&
      e.destination_input === input,
  );
  assert.ok(edge, `${stepId}.${input} does not read ${flowNodeId}.${into[0].destination_input}`);
  return recipientsEnd[into[0].source_output];
}

function readList(store, ref) {
  const obj = store.get(ref);
  assert.ok(obj, `no object at ${ref}`);
  return obj.data.confirmedRecipients.map((r) => r.contactId);
}

/** Every step reachable from `from` over the root flow's control edges, never passing `without`. */
function reachable(from, without) {
  const seen = new Set();
  const queue = [from];
  while (queue.length > 0) {
    const id = queue.pop();
    if (seen.has(id) || id === without) continue;
    seen.add(id);
    for (const e of oas.control_flow_connections) if (refOf(e.from_node) === id) queue.push(refOf(e.to_node));
  }
  return seen;
}

// --- what a person's answer does ------------------------------------------------

test("the review is shown the saved recipients as its rows, one per contact", () => {
  const { at, world } = runReview({ answer: ticked() });
  assert.equal(at, "recipient_limit_check");
  assert.deepEqual(world.shown.rows, [
    { id: "c-1", title: "Ada Example", detail: "ada@example.com · Example One" },
    { id: "c-2", title: "Ben Example", detail: "ben@example.com · Example Two" },
    { id: "c-3", title: "Cy Example", detail: "cy@example.com · Example Three" },
  ]);
});

test("a recipient left out at the review does not reach drafting", () => {
  const { at, inputs, world } = runReview({ answer: ticked("c-2") });
  assert.equal(at, "recipient_limit_check");
  assert.deepEqual(world.writes, [LIST_ID], "the kept recipients are not written onto the saved list");
  const ref = refReadBy("drafts_flow", "email-drafting-agent__draft", "confirmedRecipientsRef", world.copyEnd);
  assert.deepEqual(readList(world.store, ref), ["c-1", "c-3"], "drafting reads a recipient the person left out");
  assert.equal(world.store.get(LIST_ID).data.recipientCount, 2);
  assert.equal(inputs.recipientCount, 2, "the check before drafting counts a recipient the person left out");
});

test("a recipient left out at the review is neither filed nor sent", () => {
  const { world } = runReview({ answer: ticked("c-2") });
  // The delivery copy files the records and reads what the send mails; the send
  // is the outreach's top-level publishing step (cinatra#3089). Both take the list reference in their first
  // step (generic flow steps since cinatra-ai/cinatra#5107 and #5278): the filing reads the list from it, the
  // records it saves are built from that list.
  for (const step of ["email-delivery-agent__file_ref_wrap", "email-delivery-agent__send_inputs_wrap"]) {
    const ref = refReadBy("sender_flow", step, "confirmedRecipientsRef", world.copyEnd);
    assert.deepEqual(readList(world.store, ref), ["c-1", "c-3"], `${step} reads a recipient the person left out`);
  }
  // The send (cinatra#4860) takes its recipients only from the copy, whose read step resolved them from the kept list.
  const fed = oas.data_flow_connections.filter((e) => refOf(e.destination_node) === "send" && e.destination_input === "recipients");
  assert.deepEqual(fed.map((e) => [refOf(e.source_node), e.source_output]), [["sender_flow", "recipients"]]);
  assert.ok(!oas.data_flow_connections.some((e) => refOf(e.destination_node) === "send" && e.destination_input === "confirmedRecipientsRef"));
});

test("the campaign counts the recipients the review kept", () => {
  const { inputs, world } = runReview({ answer: ticked("c-1", "c-3") });
  assert.equal(inputs.recipientCount, 1);
  assert.equal(world.store.get(LIST_ID).data.recipientCount, 1);
  for (const consumer of ["recipient_limit_check", "too_many_recipients", "campaign_summary", "end"]) {
    const feeds = oas.data_flow_connections.filter((e) => refOf(e.destination_node) === consumer && e.destination_input === "recipientCount");
    assert.deepEqual(feeds.map((e) => `${refOf(e.source_node)}.${e.source_output}`), ["apply_pick.keptCount"], `${consumer} counts other recipients`);
  }
});

function changeList(row) {
  row.data = { confirmedRecipients: [ROWS[1]], recipientCount: 1 };
  row.version++;
}

test("a list changed during review stops the run before the answer is read", () => {
  for (const answer of [ticked("c-2"), ticked(), "not json"]) {
    const { at, refused, world } = runReview({ answer, duringReview: changeList });
    assert.equal(at, "apply_refuse");
    assert.equal(refused, "The list has changed. Start again.");
    assert.ok(!world.visited.includes("apply"));
    assert.deepEqual(world.writes, []);
    assert.deepEqual(readList(world.store, LIST_ID), ["c-2"]);
  }
});

test("a missing version on the second read stops the run", () => {
  const { at, refused, world } = runReview({ answer: ticked("c-2"), duringReview: (row) => { delete row.version; } });
  assert.equal(at, "apply_refuse");
  assert.equal(refused, "The list has changed. Start again.");
  assert.deepEqual(world.writes, []);
});

test("a change after the second read still prevents the write", () => {
  const { at, failed, world } = runReview({ answer: ticked("c-2"), beforeWrite: changeList });
  assert.equal(at, "apply");
  assert.equal(failed, "objects_update: stale version");
  assert.deepEqual(world.writes, []);
  assert.deepEqual(readList(world.store, LIST_ID), ["c-2"]);
});

test("only a shown review requires matching positive integer versions", () => {
  const pick = (review, version, versionNow) => extract(refs.apply_pick, renderTemplate(refs.apply_wrap, {
    data: { confirmedRecipients: ROWS }, userResponse: ticked("c-2"), review, version, versionNow,
  }));
  for (const [version, now] of [[3, 4], [0, 0], [null, 3], [1.5, 1.5], ["3", "3"]]) {
    const out = pick("ok", version, now);
    assert.equal(out.verdict, "refused");
    assert.equal(out.sentence, "The list has changed. Start again.");
    assert.equal(out.patch, "{}");
  }
  assert.equal(pick("ok", 3, 3).verdict, "ok");
  for (const review of ["none", "over", "", "refused"]) {
    const out = pick(review, 3, 4);
    assert.deepEqual(out, pick(review, 3, 3));
    assert.equal(out.verdict, "unchanged");
    assert.equal(out.patch, "{}");
  }
});

test("nothing ticked keeps every recipient and writes nothing", () => {
  const { at, inputs, world } = runReview({ answer: ticked() });
  assert.equal(at, "recipient_limit_check");
  assert.deepEqual(world.writes, [], "an answer that leaves nobody out writes the list");
  assert.ok(!world.visited.includes("apply"), "the write runs although nobody was left out");
  assert.deepEqual(readList(world.store, refReadBy("drafts_flow", "email-drafting-agent__draft", "confirmedRecipientsRef", world.copyEnd)), ["c-1", "c-2", "c-3"]);
  assert.equal(inputs.recipientCount, 3);
});

test("a list over the review's bound goes on without the review and keeps everyone", () => {
  const rows = Array.from({ length: 201 }, (_, i) => ({ ...ROWS[0], contactId: `c-${i + 1}`, name: `Person ${i + 1}` }));
  const { at, inputs, world } = runReview({ rows });
  assert.equal(at, "recipient_limit_check");
  assert.equal(world.shown, undefined, "the review is shown for a list over its bound");
  assert.deepEqual(world.writes, []);
  assert.equal(readList(world.store, LIST_ID).length, 201);
  assert.equal(inputs.recipientCount, 201);
  // The sentence after the review says so: the number of recipients and the review's bound.
  const summary = world.messages.find((m) => m.id === "selection_summary");
  assert.ok(summary, "the run does not say that the review was not offered");
  assert.equal(summary.inputs.overCount, 201);
  assert.equal(summary.inputs.reviewCap, 200);
  assert.match(refs.selection_summary.message, /\{% if overCount %\}This list has \{\{ overCount \}\} recipients\. The step to leave recipients out is offered for up to \{\{ reviewCap \}\}\./);
});

test("a list that cannot be read ends the run before the review and before drafting", () => {
  const wrongType = runReview({ answer: ticked("c-2"), listType: "@cinatra-ai/campaigns:context" });
  assert.equal(wrongType.at, "review_refuse");
  assert.equal(wrongType.refused, "The recipient list of this run could not be read, so no recipients were confirmed.");
  const noRows = runReview({ answer: ticked("c-2"), listData: { recipients: [] } });
  assert.equal(noRows.at, "review_refuse");
  const foreign = runForeign();
  assert.equal(foreign.at, "read_recipients", "the host reads an object that is not of this run");
  assert.match(foreign.failed, /not an object of this run/);
  for (const { world } of [wrongType, noRows, foreign]) {
    assert.equal(world.shown, undefined, "the review is shown for a list that cannot be read");
    assert.deepEqual(world.writes, []);
    for (const later of ["recipient_limit_check", "context_offeringContext", "drafts_flow"]) assert.ok(!world.visited.includes(later), later);
  }
  // After the refusal the run ends: nothing of the drafting, the delivery or the send is reachable from it.
  for (const refusal of ["review_refuse", "apply_refuse"]) {
    const after = reachable(refusal);
    for (const step of ["recipient_limit_check", "drafts_flow", "sender_flow", "send"]) assert.ok(!after.has(step), `${refusal} reaches ${step}`);
  }
});

test("an answer that ticks a recipient the list does not hold ends the run before anything is written", () => {
  const { at, refused, world } = runReview({ answer: ticked("c-9") });
  assert.equal(at, "apply_refuse");
  assert.match(refused, /names a recipient that was not offered/);
  assert.deepEqual(world.writes, []);
  const unreadable = runReview({ answer: "not json" });
  assert.equal(unreadable.at, "apply_refuse");
  assert.deepEqual(unreadable.world.writes, []);
});

/** The text the application sends for an answer the person attached a file to (cinatra-ai/cinatra#7570). */
const withFile = (text) => JSON.stringify({
  text,
  attachments: [{ artifactId: "file-1", representationRevisionId: "file-rev-1", digest: "sha256:0", mime: "text/plain", originKind: "upload" }],
});

test("an answer sent with an attached file is the same answer: a tick, no tick and one that was not offered", () => {
  const some = runReview({ answer: withFile(ticked("c-2")) });
  assert.equal(some.at, "recipient_limit_check");
  assert.deepEqual(some.world.writes, [LIST_ID]);
  assert.deepEqual(readList(some.world.store, LIST_ID), ["c-1", "c-3"]);
  assert.equal(some.inputs.recipientCount, 2);
  const none = runReview({ answer: withFile(ticked()) });
  assert.equal(none.at, "recipient_limit_check");
  assert.deepEqual(none.world.writes, []);
  assert.equal(none.inputs.recipientCount, 3);
  const wrong = runReview({ answer: withFile(ticked("c-9")) });
  assert.equal(wrong.at, "apply_refuse");
  assert.match(wrong.refused, /names a recipient that was not offered/);
  assert.deepEqual(wrong.world.writes, []);
  // A list that changed meanwhile still stops the run, with a file as without one.
  const changed = runReview({ answer: withFile(ticked("c-2")), duringReview: (object) => { object.version += 1; } });
  assert.equal(changed.at, "apply_refuse");
  assert.equal(changed.refused, "The list has changed. Start again.");
  assert.deepEqual(changed.world.writes, []);
});

/** The step after the limit check for a count: the check's template under its own grammar, then the branch's own edges. */
function afterLimit(count) {
  const m = refs.recipient_limit_check.template.match(/^\{% if recipientCount > (\d+) %\}(\w+)\{% else %\}(\w+)\{% endif %\}$/);
  assert.ok(m, "the limit check is not one if/else over recipientCount");
  const verdict = count > Number(m[1]) ? m[2] : m[3];
  const branch = refs.recipient_limit_branch.mapping[verdict] ?? "default";
  const edge = oas.control_flow_connections.find((e) => refOf(e.from_node) === "recipient_limit_branch" && (e.from_branch ?? "default") === branch);
  return refOf(edge.to_node);
}

test("an empty recipient list goes on without the review to drafting, with a count of 0", () => {
  const { at, inputs, world } = runReview({ rows: [] });
  assert.equal(at, "recipient_limit_check");
  assert.equal(world.shown, undefined, "the review is shown for an empty list");
  assert.deepEqual(world.writes, []);
  assert.equal(inputs.recipientCount, 0);
  assert.equal(afterLimit(inputs.recipientCount), "context_offeringContext", "an empty list stops before drafting");
  const summary = world.messages.find((m) => m.id === "selection_summary");
  assert.equal(summary.inputs.recipientCount, 0);
});

test("the limit check runs to its verdict with the count the review kept", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({ ...ROWS[0], contactId: `c-${i + 1}`, name: `Person ${i + 1}` }));
  const leaveOut = (n) => JSON.stringify({ selected: rows.slice(0, n).map((r) => ({ id: r.contactId, title: r.name })) });
  // 60 found, 15 left out: 45 are kept, within the limit, and the run goes on to drafting.
  const within = runReview({ rows, answer: leaveOut(15) });
  assert.equal(within.at, "recipient_limit_check");
  assert.equal(within.inputs.recipientCount, 45);
  assert.equal(afterLimit(within.inputs.recipientCount), "context_offeringContext");
  // 60 found, 5 left out: 55 are kept, over the limit, and the run stops with the sentence before drafting.
  const over = runReview({ rows, answer: leaveOut(5) });
  assert.equal(over.at, "recipient_limit_check");
  assert.equal(over.inputs.recipientCount, 55);
  assert.equal(afterLimit(over.inputs.recipientCount), "too_many_recipients");
  // The count the check reads is the kept one, not the number the fetch found.
  assert.equal(afterLimit(60), "too_many_recipients");
});

test("a run whose fetch saved no list goes on without the review and with no recipients", () => {
  const { at, inputs, world } = runReview({ saved: false });
  assert.equal(at, "recipient_limit_check");
  assert.equal(world.shown, undefined);
  assert.ok(!world.visited.includes("read_recipients"), "the run reads a list it did not save");
  assert.equal(inputs.recipientCount, 0);
});

// --- where the review stands ------------------------------------------------------

test("the review and the write come before drafting: no road reaches drafting without them", () => {
  const start = refOf(oas.start_node);
  assert.ok(reachable(start).has("drafts_flow"));
  for (const step of ["recipients_flow", "selection_summary"]) {
    assert.ok(!reachable(start, step).has("drafts_flow"), `drafting is reachable without ${step}`);
  }
  // Once a list was saved and read, drafting is reached only through the rows check and the write's decision.
  for (const step of ["review_rows_branch", "apply_branch"]) {
    assert.ok(!reachable("read_recipients", step).has("drafts_flow"), `drafting is reachable from the read without ${step}`);
  }
  // The sentence after the review is reached after the write, after an answer that leaves nobody out, or when
  // no list was saved; never straight from the review or the read.
  assert.deepEqual(
    oas.control_flow_connections
      .filter((e) => refOf(e.to_node) === "selection_summary")
      .map((e) => `${refOf(e.from_node)}${e.from_branch ? `:${e.from_branch}` : ""}`)
      .sort(),
    ["apply", "apply_branch:unchanged", "review_ref_branch:default"],
  );
  assert.ok(reachable(GATE).has("drafts_flow"), "drafting does not follow the review");
  assert.ok(!reachable("drafts_flow").has(GATE), "the review follows drafting");
  assert.ok(oas.nodes.some((n) => refOf(n) === GATE), "the review is not a step of the root flow");
});

test("only a shown review reads the same list again before checking the answer", () => {
  const next = (id, branch) => oas.control_flow_connections
    .filter((e) => refOf(e.from_node) === id && (branch === undefined || e.from_branch === branch))
    .map((e) => refOf(e.to_node));
  assert.deepEqual(next(GATE), ["read_recipients_again"]);
  assert.deepEqual(next("read_recipients_again"), ["apply_wrap"]);
  assert.deepEqual(next("review_rows_branch", "none"), ["apply_wrap"]);
  assert.deepEqual(next("review_rows_branch", "over"), ["apply_wrap"]);
  assert.deepEqual(next("apply_branch", "default"), ["apply_refuse"]);
  assert.deepEqual(next("apply_refuse"), ["apply_refused"]);
  const again = refs.read_recipients_again;
  assert.equal(again.id, "read_recipients_again");
  assert.ok(oas.nodes.some((n) => refOf(n) === again.id));
  assert.equal(again.component_type, "ApiNode");
  assert.equal(again.url, refs.read_recipients.url);
  assert.equal(again.http_method, refs.read_recipients.http_method);
  assert.deepEqual(again.data, refs.read_recipients.data);
  assert.deepEqual(again.inputs, refs.read_recipients.inputs);
  assert.deepEqual(again.data.input, { objectId: "{{ listRef }}" });
});

test("the write is the host's object update of the list the fetch saved, for this run", () => {
  const apply = refs.apply;
  assert.equal(apply.data.tool, "objects_update");
  assert.equal(apply.data.input.objectId, "{{ listRef }}");
  assert.equal(apply.data.input.data, "{{ patch }}");
  assert.equal(apply.data.input.expectedVersion, "{{ version }}");
  const feeds = (to, input) =>
    oas.data_flow_connections.filter((e) => refOf(e.destination_node) === to && e.destination_input === input).map((e) => `${refOf(e.source_node)}.${e.source_output}`);
  const version = { title: "version", type: "integer", default: 0 };
  assert.deepEqual(refs.read_recipients.outputs.find((o) => o.title === "version"), version);
  assert.deepEqual(refs.read_recipients_again.outputs, [version]);
  for (const id of ["read_recipients", "read_recipients_again"]) {
    assert.deepEqual(feeds(id, "listRef"), ["review_ref.listRef"]);
    assert.deepEqual(feeds(id, "agent_run_id"), ["start.cinatra_run_id"]);
  }
  for (const [from, to, input] of [
    ["read_recipients", "apply_wrap", "version"],
    ["read_recipients_again", "apply_wrap", "versionNow"],
    ["read_recipients", "apply", "version"],
  ]) {
    assert.deepEqual(refs[to].inputs.find((i) => i.title === input), { ...version, title: input });
    assert.deepEqual(feeds(to, input), [from + ".version"]);
  }
  assert.deepEqual(feeds("apply", "listRef"), ["review_ref.listRef"]);
  assert.deepEqual(feeds("apply", "patch"), ["apply_pick.patch"]);
  assert.deepEqual(feeds("apply", "agent_run_id"), ["start.cinatra_run_id"]);
  assert.deepEqual(feeds("review_ref_wrap", "confirmedRecipientsRef"), ["recipients_flow.confirmedRecipientsRef"]);
  // Drafting and delivery read the same reference the write updated.
  assert.deepEqual(feeds("drafts_flow", "confirmedRecipientsRef"), ["recipients_flow.confirmedRecipientsRef"]);
  assert.deepEqual(feeds("sender_flow", "confirmedRecipientsRef"), ["recipients_flow.confirmedRecipientsRef"]);
});

test("no step calls the old recipients persist, and nothing names its review binding", () => {
  for (const [label, raw] of [
    ["cinatra/oas.json", oasRaw],
    ["package.json", manifestRaw],
    ["scripts/children/email-recipient-selection-agent.oas.json", readFileSync(path.join(root, "scripts/children/email-recipient-selection-agent.oas.json"), "utf8")],
  ]) {
    assert.ok(!raw.includes("email_outreach_recipients_update"), `${label} still calls the recipients persist`);
    assert.ok(!raw.includes("campaign-recipients-review"), `${label} still names the recipients review binding`);
  }
});
