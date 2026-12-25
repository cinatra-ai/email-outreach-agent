// ---------------------------------------------------------------------------
// Embedded copy parity — zero-dependency, runs under tests/run.mjs.
//
// cinatra-ai/cinatra#3096 item (7): the embedded copies of the three child
// flows are re-inlined from the children so they cannot drift again — at
// commit, checked in CI. The generator (scripts/embedded-copies.mjs) writes
// each copy from its child's committed flow at the pinned commit (a snapshot
// under scripts/children/), with the child's step ids prefixed, and with
// exactly the differences the declared list (scripts/embedded-copies.json)
// names, each with its child and its reason. These arms fail the pack's own
// suite whenever an embedded copy differs from its child in anything the
// list does not declare, and whenever a declared difference no longer applies.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  FLOW_PATH,
  checkFlowText,
  KINDS,
  ROOT,
  generateCopy,
  generateFlow,
  gitBlobSha,
  loadChild,
  loadChildBuffer,
  loadList,
  serialize,
  writeCopies,
} from "../scripts/embedded-copies.mjs";

const list = loadList();
const children = list.map((group) => loadChild(group));
const flowText = readFileSync(path.join(ROOT, FLOW_PATH), "utf8");
const flow = JSON.parse(flowText);
const groupFor = (copyId) => list.findIndex((group) => group.copyId === copyId);

/** A copy without its source record, the one member the outreach adds to what the child's pack expects. */
const withoutRecord = ({ metadata, ...copy }) => copy;

/** Every path at which two JSON values differ (object key order aside). */
function differingPaths(a, b, at = "", out = []) {
  const bothObjects =
    a !== null && b !== null && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b);
  if (!bothObjects) {
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(at || "/");
    return out;
  }
  const keys = Array.isArray(a)
    ? [...Array(Math.max(a.length, b.length)).keys()].map(String)
    : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const key of keys) differingPaths(a[key], b[key], `${at}/${key}`, out);
  return out;
}

function assertCopyIsItsChild(copyId) {
  const index = groupFor(copyId);
  assert.ok(index >= 0, `the declared list carries no entry for ${copyId}`);
  const committed = flow.$referenced_components[copyId];
  assert.ok(committed, `${FLOW_PATH} carries no copy ${copyId}`);
  const generated = generateCopy(children[index], list[index]);
  const paths = differingPaths(committed, generated);
  assert.deepEqual(
    paths,
    [],
    `${copyId} differs from ${list[index].repository} at ${list[index].commit} beyond the declared list ` +
      `(run node scripts/embedded-copies.mjs --write): ${paths.join(", ")}`,
  );
}

test("(7) each child snapshot is that child's committed flow at its pinned commit", () => {
  assert.equal(list.length, 3);
  for (const group of list) {
    assert.match(group.commit, /^[0-9a-f]{40}$/, `${group.repository}: the pinned commit is not a full sha`);
    assert.match(group.blob, /^[0-9a-f]{40}$/, `${group.repository}: the snapshot blob is not a full sha`);
    assert.equal(
      gitBlobSha(loadChildBuffer(group)),
      group.blob,
      `${group.snapshot} is not ${group.repository}'s cinatra/oas.json at ${group.commit}`,
    );
  }
});

test("(7) every declared difference names its child and its reason and still applies", () => {
  for (const [index, group] of list.entries()) {
    assert.ok(Array.isArray(group.declared) && group.declared.length > 0, `${group.repository}: no declared list`);
    for (const [at, entry] of group.declared.entries()) {
      const label = `${group.repository} entry ${at + 1}`;
      assert.equal(entry.child, group.repository, `${label} does not name its child`);
      assert.ok(KINDS.includes(entry.kind), `${label} has an unknown kind ${entry.kind}`);
      assert.equal(typeof entry.reason, "string", `${label} carries no reason`);
      assert.ok(entry.reason.trim().length > 0, `${label} carries an empty reason`);
    }
    assert.doesNotThrow(() => generateCopy(children[index], group), `${group.repository}: a declared entry no longer applies`);
    // A stale declaration fails: an entry whose target the child does not have throws, naming the child.
    const stale = {
      ...group,
      declared: [...group.declared, { child: group.repository, kind: "omit-step", step: "absent_step", reason: "probe" }],
    };
    assert.throws(() => generateCopy(children[index], stale), (error) => error.message.includes(group.repository));
    // A declaration the child already meets fails too: a second copy of an edge or of a stored value.
    for (const entry of group.declared.filter((e) => ["control-edge", "data-edge", "copy-value", "add-value"].includes(e.kind))) {
      const redundant = { ...group, declared: [...group.declared, entry] };
      assert.throws(
        () => generateCopy(children[index], redundant),
        (error) => error.message.includes(group.repository) && error.message.includes(`(${entry.kind})`),
        `${group.repository}: a repeated ${entry.kind} entry is accepted`,
      );
    }
  }
});

test("(7) an add-value entry adds a value the child lacks, and refuses one the child has, a path it lacks or an entry with no value", () => {
  const child = {
    component_type: "Flow",
    id: "child",
    nodes: [],
    control_flow_connections: [],
    data_flow_connections: [],
    $referenced_components: {
      s: { component_type: "ApiNode", id: "s", name: "s", metadata: { cinatra: { riskClass: "write" } } },
    },
  };
  const group = { repository: "org/child", prefix: "p-", copyId: "copy", declared: [] };
  const entry = (extra = {}) => ({
    child: "org/child",
    kind: "add-value",
    step: "s",
    path: "metadata.cinatra.tools",
    value: ["a_b"],
    reason: "probe",
    ...extra,
  });
  const made = generateCopy(child, { ...group, declared: [entry()] });
  assert.deepEqual(made.$referenced_components["p-s"].metadata.cinatra.tools, ["a_b"]);
  assert.equal(made.$referenced_components["p-s"].metadata.cinatra.riskClass, "write");
  assert.equal(Object.hasOwn(child.$referenced_components.s.metadata.cinatra, "tools"), false, "the child is changed");
  const refused = (declared, text) =>
    assert.throws(
      () => generateCopy(child, { ...group, declared: [declared] }),
      (error) => error.message.includes("org/child") && error.message.includes("(add-value)") && error.message.includes(text),
      JSON.stringify(declared),
    );
  refused(entry({ path: "metadata.cinatra.riskClass" }), "already present");
  refused(entry({ path: "metadata.absent.tools" }), "is absent");
  refused(entry({ step: "absent_step" }), "is absent");
  const { value: _value, ...noValue } = entry();
  refused(noValue, "no value");
});

test("(7) a filing step's own node_id follows its step id through the prefix and a rename", () => {
  const filing = (id) => ({
    component_type: "ApiNode",
    id,
    name: id,
    data: { tool: "artifact_materialize", input: { content: "{{ x }}", node_id: id } },
  });
  const child = {
    component_type: "Flow",
    id: "child",
    nodes: [{ $component_ref: "file_a" }, { $component_ref: "file_b" }],
    control_flow_connections: [],
    data_flow_connections: [],
    $referenced_components: {
      file_a: filing("file_a"),
      file_b: filing("file_b"),
      other: { component_type: "ApiNode", id: "other", name: "other", data: { tool: "objects_save", input: { node_id: "other" } } },
    },
  };
  const group = {
    repository: "org/child",
    prefix: "p-",
    copyId: "copy",
    declared: [{ child: "org/child", kind: "rename-step", step: "file_b", to: "file_c", reason: "probe" }],
  };
  const made = generateCopy(child, group).$referenced_components;
  // The host requires the materialize input's node_id to equal its ApiNode's id.
  assert.equal(made["p-file_a"].data.input.node_id, "p-file_a");
  assert.equal(made["p-file_c"].data.input.node_id, "p-file_c");
  // Another tool's input is not a step identity and is kept as it is.
  assert.equal(made["p-other"].data.input.node_id, "other");
  assert.equal(child.$referenced_components.file_a.data.input.node_id, "file_a", "the child is changed");
});

/** A child flow whose steps carry their `data` as a JSON text. */
function stringFormChild(texts) {
  const steps = {};
  for (const [id, text] of Object.entries(texts)) {
    steps[id] = { component_type: "ApiNode", id, name: id, data: text(id) };
  }
  return {
    component_type: "Flow",
    id: "child",
    nodes: Object.keys(steps).map((id) => ({ $component_ref: id })),
    control_flow_connections: [],
    data_flow_connections: [],
    $referenced_components: steps,
  };
}

const filingText = (indent, tail = "") => (id) =>
  JSON.stringify({ tool: "artifact_materialize", input: { content: "{{ x }}", node_id: id } }, null, indent) + tail;
const otherText = () => '{ "tool": "objects_save",  "input": {"node_id": "other"} }';
const stringGroup = (declared = []) => ({ repository: "org/child", prefix: "p-", copyId: "copy", declared });

test("(7) a string-form filing step's own node_id follows its step id through the prefix and a rename, in the form it was written", () => {
  for (const [label, indent, tail] of [["compact", undefined, ""], ["two-space", 2, "\n"], ["four-space", 4, ""], ["tab", "\t", "\n"]]) {
    const child = stringFormChild({ file_a: filingText(indent, tail), file_b: filingText(indent, tail), other: otherText });
    const declared = [{ child: "org/child", kind: "rename-step", step: "file_b", to: "file_c", reason: "probe" }];
    const made = generateCopy(child, stringGroup(declared)).$referenced_components;
    for (const [from, to] of [["file_a", "p-file_a"], ["file_b", "p-file_c"]]) {
      assert.equal(typeof made[to].data, "string", `${label}: the data is no longer a text`);
      assert.equal(made[to].data, filingText(indent, tail)(to), `${label}: ${to} is not its input moved, in its own form`);
      assert.equal(made[to].id, to);
      assert.equal(child.$referenced_components[from].data, filingText(indent, tail)(from), "the child is changed");
    }
    // Another tool's input is not a step identity: its text is kept byte for byte.
    assert.equal(made["p-other"].data, otherText());
  }
});

test("(7) a string-form filing step whose text does not parse or whose input is not an object fails, naming the step", () => {
  const refused = (data, text) => {
    const child = stringFormChild({ file_a: () => data });
    assert.throws(
      () => generateCopy(child, stringGroup()),
      (error) => error.message.includes("org/child") && error.message.includes("file_a") && error.message.includes(text),
      data,
    );
  };
  refused('{"tool": "artifact_materialize", "input": {"node_id": "file_a"', "does not parse");
  refused('{"tool":"artifact_materialize","input":"{\\"node_id\\":\\"file_a\\"}"}', "input");
});

/** The data text of the one step `file_a` after a generator run with the prefix `p-`. */
const movedText = (data, id = "file_a") =>
  generateCopy(stringFormChild({ [id]: () => data }), stringGroup()).$referenced_components[`p-${id}`].data;

test("(7) a string-form filing step written with ordinary spaces on one line is accepted and its node_id moves", () => {
  const data = '{"tool": "artifact_materialize", "input": {"content": "{{ x }}", "node_id": "file_a"}, "mode": [1, 2]}';
  assert.equal(movedText(data), data.replace('"node_id": "file_a"', '"node_id": "p-file_a"'));
  const spaced = '  { "tool" : "artifact_materialize" ,"input":{ "node_id" :  "file_a" , "content":"c" } }  ';
  assert.equal(movedText(spaced), spaced.replace('"file_a"', '"p-file_a"'));
});

test("(7) a string-form filing step with CRLF line ends keeps every CR and LF", () => {
  const data = '{\r\n  "tool": "artifact_materialize",\r\n  "input": {\r\n    "node_id": "file_a"\r\n  }\r\n}\r\n';
  assert.equal(movedText(data), data.replace('"file_a"', '"p-file_a"'));
});

test("(7) a string-form filing step with mixed indentation keeps it", () => {
  const data = '{\n\t"tool": "artifact_materialize",\n  "input": {\n\t  "content": "c",\n    \t"node_id":\t"file_a"\n\n},\n \t"z": 1}\n\n';
  assert.equal(movedText(data), data.replace('"file_a"', '"p-file_a"'));
});

test("(7) only the node_id that is a direct member of the top-level input moves", () => {
  const data =
    '{"early": {"input": {"node_id": "file_a"}}, "node_id": "file_a", "note": "\\"input\\": {\\"node_id\\": \\"file_a\\"}", ' +
    '"tool": "artifact_materialize", "input": {"deep": {"node_id": "file_a", "input": {"node_id": "file_a"}}, ' +
    '"list": [{"node_id": "file_a"}], "text": "\\"node_id\\": \\"file_a\\"", "node_id": "file_a"}, "late": {"node_id": "file_a"}}';
  const made = movedText(data);
  const tail = '"node_id": "file_a"}, "late"';
  assert.ok(data.includes(tail));
  assert.equal(made, data.replace(tail, '"node_id": "p-file_a"}, "late"'));
  assert.equal(JSON.parse(made).input.node_id, "p-file_a");
});

test("(7) a number format, a duplicate key elsewhere and the key order survive byte for byte", () => {
  const data =
    '{"input": {"n": [1.0E+2, -0, 0.10, 1e5, 2E-0], "c": 1, "c": 2, "node_id": "file_a", "a": 0}, "tool": "artifact_materialize", "tool": "artifact_materialize"}';
  assert.equal(movedText(data), data.replace('"node_id": "file_a"', '"node_id": "p-file_a"'));
});

test("(7) a duplicate input or node_id member in a filing text fails, naming the step", () => {
  for (const data of [
    '{"tool": "artifact_materialize", "input": {"node_id": "file_a", "node_id": "file_a"}}',
    '{"tool": "artifact_materialize", "input": {"node_id": "file_a"}, "input": {"node_id": "file_a"}}',
    '{"tool": "artifact_materialize", "input": {"node_id": "file_a"}, "in\\u0070ut": {"node_id": "file_a"}}',
  ]) {
    assert.throws(
      () => movedText(data),
      (error) => error.message.includes("org/child") && error.message.includes("file_a") && error.message.includes("more than once"),
      data,
    );
  }
});

test("(7) a node_id token written with \\u escapes is replaced by a token in that style", () => {
  const data = '{"tool": "artifact_materialize", "input": {"node_id": "file\\u005fa"}}';
  assert.equal(movedText(data), '{"tool": "artifact_materialize", "input": {"node_id": "p-file_a"}}');
  const accented = '{"tool": "artifact_materialize", "input": {"node_id": "d\\u00e9"}}';
  assert.equal(movedText(accented, "d\u00e9"), '{"tool": "artifact_materialize", "input": {"node_id": "p-d\\u00e9"}}');
  const plain = '{"tool": "artifact_materialize", "input": {"node_id": "d\u00e9"}}';
  assert.equal(movedText(plain, "d\u00e9"), '{"tool": "artifact_materialize", "input": {"node_id": "p-d\u00e9"}}');
});

test("(7) a text of another tool, or a filing text whose node_id is not its own id, stays byte for byte", () => {
  const other = '{ "tool" : "objects_save" ,\r\n "input": {"node_id":   "file_a"} }';
  assert.equal(movedText(other), other);
  const foreign = '{ "tool": "artifact_materialize" ,\r\n "input": {"node_id":   "elsewhere"} }';
  assert.equal(movedText(foreign), foreign);
  const absent = '{ "tool": "artifact_materialize" , "input": {"content": "c"} }';
  assert.equal(movedText(absent), absent);
});

test("(7) a second generator run over an irregularly written filing text changes nothing", () => {
  const data = '{\r\n"tool": "artifact_materialize", "input": {"node_id": "file_a",\t"n": 1.50}\r\n}';
  const child = stringFormChild({ file_a: () => data, other: otherText });
  const group = stringGroup();
  const parent = {
    component_type: "Flow",
    id: "parent",
    $referenced_components: { copy: { component_type: "Flow", id: "stale" }, keep: { id: "keep" } },
  };
  const parentText = serialize(parent);
  const first = writeCopies(parentText, generateFlow(parent, [group], [child]), [group]);
  const second = writeCopies(first, generateFlow(JSON.parse(first), [group], [child]), [group]);
  assert.equal(second, first, "a second run changed the text");
  assert.equal(
    JSON.parse(first).$referenced_components.copy.$referenced_components["p-file_a"].data,
    data.replace('"file_a"', '"p-file_a"'),
  );
});

test("(7) a string-form filing step is generated byte for byte again by a second run", () => {
  const child = stringFormChild({ file_a: filingText(2, "\n"), other: otherText });
  const group = stringGroup();
  const parent = {
    component_type: "Flow",
    id: "parent",
    $referenced_components: { copy: { component_type: "Flow", id: "stale" }, keep: { id: "keep" } },
  };
  const parentText = serialize(parent);
  const first = writeCopies(parentText, generateFlow(parent, [group], [child]), [group]);
  const second = writeCopies(first, generateFlow(JSON.parse(first), [group], [child]), [group]);
  assert.notEqual(first, parentText, "the first run changed nothing");
  assert.equal(second, first, "a second run changed the text");
  assert.equal(
    JSON.parse(first).$referenced_components.copy.$referenced_components["p-file_a"].data,
    filingText(2, "\n")("p-file_a"),
  );
});

test("(7) the recipient selection copy is its child but for the declared differences", () => {
  assertCopyIsItsChild("email-recipient-selection-subflow");
});

test("(7) the drafting copy is its child but for the declared differences", () => {
  assertCopyIsItsChild("email-drafting-subflow");
});

test("(7) the delivery copy is its child but for the declared differences", () => {
  assertCopyIsItsChild("email-delivery-subflow");
});

test("(7) the committed flow is exactly what the generator writes", () => {
  const written = serialize(generateFlow(flow, list, children));
  assert.ok(
    written === flowText,
    `${FLOW_PATH} is not byte for byte what node scripts/embedded-copies.mjs --write writes`,
  );
  // --write replaces the three copies only: a byte outside them is kept as it is.
  const generated = generateFlow(flow, list, children);
  assert.equal(writeCopies(flowText, generated, list), flowText);
  const outside = flowText.replace('"agentspec_version": ', '"agentspec_version":  ');
  assert.notEqual(outside, flowText, "the probe changed nothing");
  assert.equal(writeCopies(outside, generated, list), outside, "--write rewrote bytes outside the three copies");
  // Every $component_ref of a copy carries the prefix once, the ones inside its steps included.
  const [group] = list;
  const nested = JSON.parse(JSON.stringify(children[0]));
  const omitted = new Set(group.declared.filter((e) => e.kind === "omit-step").map((e) => e.step));
  const [firstStep, secondStep] = Object.keys(nested.$referenced_components).filter((id) => !omitted.has(id));
  nested.$referenced_components[firstStep].probe = { $component_ref: secondStep };
  const copy = generateCopy(nested, group);
  const renamed = (id) => group.declared.find((e) => e.kind === "rename-step" && e.step === id)?.to ?? id;
  assert.deepEqual(copy.$referenced_components[group.prefix + renamed(firstStep)].probe, {
    $component_ref: group.prefix + renamed(secondStep),
  });
});

test("(7) the parent hands each copy only inputs it takes and reads only outputs it hands on, the campaign id included", () => {
  const generated = generateFlow(flow, list, children);
  const refs = generated.$referenced_components;
  const copyOf = {};
  for (const stepId of ["recipients_flow", "drafts_flow", "sender_flow"]) {
    const step = refs[stepId];
    assert.equal(step?.component_type, "FlowNode", `${stepId} is not a flow step`);
    const copyId = step.subflow?.$component_ref;
    assert.ok(groupFor(copyId) >= 0, `${stepId} runs ${copyId}, which the declared list does not generate`);
    copyOf[stepId] = refs[copyId];
  }
  const titles = (items) => (items ?? []).map((item) => item.title);
  const problems = [];
  for (const edge of generated.data_flow_connections) {
    const into = copyOf[edge.destination_node.$component_ref];
    if (into && !titles(into.inputs).includes(edge.destination_input)) {
      problems.push(`${edge.name}: ${into.id} takes no input ${edge.destination_input}`);
    }
    const outOf = copyOf[edge.source_node.$component_ref];
    if (outOf && !titles(outOf.outputs).includes(edge.source_output)) {
      problems.push(`${edge.name}: ${outOf.id} hands on no output ${edge.source_output}`);
    }
  }
  for (const stepId of ["recipients_flow", "drafts_flow"]) {
    const rewired = generated.data_flow_connections.find(
      (edge) =>
        edge.source_node.$component_ref === "context_setup" &&
        edge.source_output === "campaignId" &&
        edge.destination_node.$component_ref === stepId &&
        edge.destination_input === "campaignId",
    );
    if (!rewired) problems.push(`the campaign id is not handed to ${stepId}`);
    else if (rewired.name !== `context_setup_to_${stepId}_campaignId`) problems.push(`${rewired.name} is misnamed`);
  }
  assert.deepEqual(problems, []);
});

// The declared list leaves the child's recipient limit paragraph out of the
// recipient fetch prompt, because the outreach declares no recipient limit. The
// prompt then must not name that limit anywhere else either: a reference to an
// omitted rule is a road the prompt no longer defines.
test("(7) the recipient fetch prompt names no recipient limit that the copy omits", () => {
  const index = groupFor("email-recipient-selection-subflow");
  const group = list[index];
  assert.ok(
    group.declared.some((e) => e.kind === "omit-text" && e.step === "generate" && /Recipient limit/.test(e.text)),
    "the declared list no longer omits the recipient limit paragraph",
  );
  const generated = generateCopy(children[index], group);
  const committed = flow.$referenced_components["email-recipient-selection-subflow"];
  for (const [label, copy] of [["generated", generated], ["committed", committed]]) {
    const system = copy.$referenced_components["email-recipient-selection-agent__generate"]?.data?.system;
    assert.equal(typeof system, "string", `the ${label} copy has no recipient fetch prompt`);
    assert.ok(!/recipient limit|maxRecipients/i.test(system), `the ${label} recipient fetch prompt still names the recipient limit`);
    assert.ok(system.includes("except an error JSON of Step 1"), `the ${label} prompt lost the Step 1 error exception`);
  }
});

// The drafting pack ships the copy it expects the outreach to carry, taken whole
// (cinatra-ai/email-drafting-agent 29e4210c75342dad039370e732df34777c5b09e9,
// tests/fixtures/email-outreach-drafting-subflow.json, blob
// 5cf314ec14b63de6dc38e6f5f05711cc33154662, copied here under the same name with
// its step prefix written as the drafting agent's package name).
// The outreach carries that copy but for one change: its review is hoisted to
// the outreach's top level as drafts_review_gate, because the application opens
// a review with its artifacts only at a review step of the root flow
// (core's check that a review step with artifacts is a node of the top-level flow). The copy then hands out the filed
// bodies (reviewTargets) and its input check's verdict (output) through its end
// instead of the review's note (userResponse), and the filing step joins the end.
test("(7) the drafting copy is exactly the copy the drafting pack expects at the pinned commit, but for its hoisted review", () => {
  const index = groupFor("email-drafting-subflow");
  assert.equal(list[index].commit, "29e4210c75342dad039370e732df34777c5b09e9");
  const expectedText = readFileSync(path.join(ROOT, "tests", "fixtures", "email-outreach-drafting-subflow.json"));
  assert.equal(gitBlobSha(expectedText), "5457f881bc651c78684f984c09507116627e7cba");
  const expected = JSON.parse(expectedText.toString("utf8"));
  const committed = flow.$referenced_components["email-drafting-subflow"];
  assert.equal(serialize(generateCopy(children[index], list[index])), serialize(committed));

  // The hoisted review is the pack's own review step, byte for byte but for its id and for its description, which
  // keeps the text the outreach showed for this review before (the drafting step's former gate step description).
  const gate = expected.$referenced_components["email-drafting-agent__approval_gate"];
  const description = "Review and approve initial email drafts before they are sent.";
  assert.equal(
    serialize(flow.$referenced_components.drafts_review_gate),
    serialize({ ...gate, id: "drafts_review_gate", metadata: { cinatra: { ...gate.metadata.cinatra, description } } }),
  );

  // Every other step is the pack's own, byte for byte; the end trades the note for the two outputs it hands out.
  const keep = (id) => id !== "email-drafting-agent__approval_gate";
  assert.deepEqual(Object.keys(committed.$referenced_components), Object.keys(expected.$referenced_components).filter(keep));
  for (const id of Object.keys(committed.$referenced_components)) {
    if (id === "email-drafting-agent__end") continue;
    // The draft step differs by its declared agent id alone: the pinned fixture still names the older short name.
    const want = expected.$referenced_components[id];
    const declared = id === "email-drafting-agent__draft" ? { ...want, data: { ...want.data, agent_id: "email-drafting-agent" } } : want;
    assert.equal(serialize(committed.$referenced_components[id]), serialize(declared), id);
  }
  const predicateOutput = expected.$referenced_components["email-drafting-agent__check_inputs_predicate"].outputs.find((o) => o.title === "output");
  const filedTargets = expected.$referenced_components["email-drafting-agent__file_drafts"].outputs.find((o) => o.title === "reviewTargets");
  const endOutputs = (outputs) => [...outputs.filter((o) => o.title !== "userResponse"), filedTargets, predicateOutput];
  assert.equal(
    serialize(committed.$referenced_components["email-drafting-agent__end"]),
    serialize({ ...expected.$referenced_components["email-drafting-agent__end"], outputs: endOutputs(expected.$referenced_components["email-drafting-agent__end"].outputs) }),
  );
  assert.deepEqual(committed.outputs, endOutputs(expected.outputs));
  assert.deepEqual(committed.nodes, expected.nodes.filter((n) => keep(n.$component_ref)));

  // The edges: the pack's own, less every edge of the review, plus the three that join the copy's end.
  const touchesGate = (e) =>
    [e.from_node, e.to_node, e.source_node, e.destination_node].some((n) => n?.$component_ref === "email-drafting-agent__approval_gate");
  // The drafting pack's fixture lists the read's edges in another order than its flow (the generator copies the flow's
  // order); the order of edges carries no meaning, so the edges are compared by name.
  const byName = (edges) => [...edges].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  assert.deepEqual(byName(committed.control_flow_connections), byName([
    ...expected.control_flow_connections.filter((e) => !touchesGate(e)),
    {
      component_type: "ControlFlowEdge",
      name: "email-drafting-agent__file_drafts_to_end",
      from_node: { $component_ref: "email-drafting-agent__file_drafts" },
      to_node: { $component_ref: "email-drafting-agent__end" },
    },
  ]));
  const dataEdge = (from, output) => ({
    component_type: "DataFlowEdge",
    name: `email-drafting-agent__${from}_to_end_${output}`,
    source_node: { $component_ref: `email-drafting-agent__${from}` },
    source_output: output,
    destination_node: { $component_ref: "email-drafting-agent__end" },
    destination_input: output,
  });
  assert.deepEqual(byName(committed.data_flow_connections), byName([
    ...expected.data_flow_connections.filter((e) => !touchesGate(e)),
    dataEdge("file_drafts", "reviewTargets"),
    dataEdge("check_inputs_predicate", "output"),
  ]));
  // The copy's metadata is the outreach's own source record, checked in the record test below.
  const rest = (copy) => {
    const { $referenced_components, nodes, outputs, control_flow_connections, data_flow_connections, metadata, ...others } = copy;
    return others;
  };
  assert.deepEqual(rest(committed), rest(expected));
});

// The snapshot's source revision: the drafting pack's main at its pull request 67 (the campaign id is tested by a
// regex step, `campaign_match`, and the decision is a plain three-way choice; the filing step is the list form; the
// saved drafts are read and bound by generic flow steps, cinatra-ai/cinatra#5107, and the pack declares no tool).
test("(3562) the drafting snapshot is the drafting pack's flow file at 29e4210, and nothing older", () => {
  const group = list[groupFor("email-drafting-subflow")];
  assert.equal(group.repository, "cinatra-ai/email-drafting-agent");
  assert.equal(group.commit, "29e4210c75342dad039370e732df34777c5b09e9");
  assert.equal(group.blob, "14372a0061f03b8248998cf64122ba3a1640ae06");
  assert.equal(gitBlobSha(loadChildBuffer(group)), "14372a0061f03b8248998cf64122ba3a1640ae06");
  const child = loadChild(group);
  assert.equal(child.$referenced_components.campaign_match?.component_type, "PluginRegexNode");
  assert.equal(child.$referenced_components.check_inputs_predicate.inputs.some((i) => i.title === "campaignId"), false);
  assert.equal(child.$referenced_components.read_drafts?.component_type, "PluginExtractNode");
  assert.ok(!JSON.stringify(child).includes("extension_tool"), "the drafting snapshot still calls a declared tool");
});

// --check names a copy that drifts from the pinned source: a hand edit of the copy in the flow, and a snapshot
// that no longer gives the committed copy, are both reported; the committed pair is current.
test("(3562) --check fails when the embedded drafting copy drifts from its pinned source", () => {
  assert.deepEqual(checkFlowText(flowText, list, children), []);
  const index = groupFor("email-drafting-subflow");
  // The copy is edited in the flow: the regex pattern loses its white-space allowance.
  const editedCopy = JSON.parse(flowText);
  const step = editedCopy.$referenced_components["email-drafting-subflow"].$referenced_components["email-drafting-agent__campaign_match"];
  step.regex_pattern = step.regex_pattern.replace("[ \\t\\r\\n]*", "");
  assert.notEqual(step.regex_pattern, flow.$referenced_components["email-drafting-subflow"].$referenced_components["email-drafting-agent__campaign_match"].regex_pattern);
  assert.match(checkFlowText(serialize(editedCopy), list, children).join("\n"), /email-drafting-subflow differs from its child/);
  // The source moves under the committed copy: the snapshot's pattern is changed, the flow is not.
  const movedChild = JSON.parse(JSON.stringify(children[index]));
  movedChild.$referenced_components.campaign_match.regex_pattern = "^[0-9a-f]{8}$";
  const moved = children.map((child, at) => (at === index ? movedChild : child));
  assert.match(checkFlowText(flowText, list, moved).join("\n"), /email-drafting-subflow differs from its child/);
  // The recipient and delivery copies are not reported for it.
  assert.doesNotMatch(checkFlowText(serialize(editedCopy), list, children).join("\n"), /recipient-selection-subflow|delivery-subflow/);
});

// A tool step of an embedded copy runs the CHILD's own module (the platform proves the step is, apart from its id, the
// verbatim copy of exactly one ApiNode of the child's installed flow, and that the child declares the tool embeddable).
// So the tool calls of every copy must be nodes of the pinned snapshot, byte for byte but for the prefixed id and the
// declared differences: a copy's tool step that drifts from its child would be refused by the platform at run time.
test("(3562) every tool step of a copy is the pinned child's own tool step, apart from its id", () => {
  const toolSteps = (steps) => Object.values(steps).filter((s) => s?.component_type === "ApiNode" && s.data?.tool === "extension_tool");
  const seen = [];
  for (const [index, group] of list.entries()) {
    const copy = flow.$referenced_components[group.copyId].$referenced_components;
    const child = children[index].$referenced_components;
    for (const step of toolSteps(copy)) {
      const own = Object.entries(child).filter(([id, node]) => group.prefix + id === step.id && node.component_type === "ApiNode");
      assert.equal(own.length, 1, `${step.id} is no step of ${group.repository} at ${group.commit}`);
      const strip = (node) => {
        const { id: _id, name: _name, ...rest } = node;
        return rest;
      };
      assert.deepEqual(strip(step), strip(own[0][1]), `${step.id} differs from ${group.repository}'s step ${own[0][0]}`);
      assert.equal(typeof own[0][1].data.input.name, "string");
      seen.push(`${group.prefix}${own[0][0]}:${own[0][1].data.input.name}`);
    }
  }
  // No copy calls a declared tool: the drafting copy and the delivery copy read and file with generic flow steps
  // (cinatra-ai/cinatra#5107), the delivery copy's filing step being the host's objects_save_many.
  assert.deepEqual(seen.sort(), []);
});

const DRAFTS = flow.$referenced_components["email-drafting-subflow"].$referenced_components;
const campaignPattern = DRAFTS["email-drafting-agent__campaign_match"].regex_pattern;

test("(3562) the embedded copy carries the campaign regex step with the drafting pack's exact pattern, and no older check", () => {
  const step = DRAFTS["email-drafting-agent__campaign_match"];
  assert.equal(step.component_type, "PluginRegexNode");
  assert.equal(step.return_first_match_only, false);
  assert.equal(
    step.regex_pattern,
    "^[ \\t\\r\\n]*([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})[ \\t\\r\\n]*$",
  );
  const predicate = DRAFTS["email-drafting-agent__check_inputs_predicate"];
  assert.deepEqual(predicate.inputs.map((i) => i.title), ["matches", "campaignMatches"]);
  assert.ok(!predicate.template.includes("{% set") && !predicate.template.includes("trim") && !predicate.template.includes("campaignId"));
  // The only model-driven step of the copy is the drafting step itself.
  const llmSteps = Object.values(DRAFTS).filter((s) => s.data && typeof s.data === "object" && (s.data.system !== undefined || s.data.cinatra_llm !== undefined));
  assert.deepEqual(llmSteps.map((s) => s.id), ["email-drafting-agent__draft"]);
  const edge = (from, to) =>
    flow.$referenced_components["email-drafting-subflow"].control_flow_connections.some(
      (e) => e.from_node.$component_ref === from && e.to_node.$component_ref === to,
    );
  assert.ok(edge("email-drafting-agent__uuid_match", "email-drafting-agent__campaign_match") && edge("email-drafting-agent__campaign_match", "email-drafting-agent__check_inputs_predicate"));
  assert.ok(!edge("email-drafting-agent__uuid_match", "email-drafting-agent__check_inputs_predicate"));
  const data = flow.$referenced_components["email-drafting-subflow"].data_flow_connections.map(
    (e) => `${e.source_node.$component_ref}.${e.source_output} -> ${e.destination_node.$component_ref}.${e.destination_input}`,
  );
  assert.ok(data.includes("email-drafting-agent__start.campaignId -> email-drafting-agent__campaign_match.text"));
  assert.ok(data.includes("email-drafting-agent__campaign_match.output -> email-drafting-agent__check_inputs_predicate.campaignMatches"));
  assert.ok(!data.some((e) => e.endsWith("email-drafting-agent__check_inputs_predicate.campaignId")));
});

/** Python's re.findall as the runtime's regex step calls it (no flags), empty matches dropped. */
function findall(pattern, text) {
  return [...String(text).matchAll(new RegExp(pattern, "g"))].map((m) => (m[1] === undefined ? m[0] : m[1])).filter((m) => m !== "");
}

// The pattern has the same meaning in Python and in JavaScript (no \A, \Z or named group). The runtime's step is not
// available to this repository's suite, so the call shape the drafting pack's own suite uses is repeated here.
test("(3562) the campaign pattern accepts a valid id, and refuses a wrong length, non-hex and invisible characters", () => {
  const U = "11111111-1111-4111-8111-111111111111";
  const matches = (text) => findall(campaignPattern, text).length > 0;
  for (const ok of [U, U.toUpperCase(), "abcdef01-2345-6789-ABCD-EF0123456789", ` ${U}`, `\n${U}\r\n`, `  ${U} \t\r\n`]) {
    assert.ok(matches(ok), JSON.stringify(ok));
  }
  assert.deepEqual(findall(campaignPattern, `  ${U}\n`), [U]);
  const refused = {
    empty: "",
    "36 characters, 35 hex": U.slice(1),
    "37 characters": `${U}a`,
    "35 characters": U.slice(0, 35),
    "non-hex": `g${U.slice(1)}`,
    "hyphen misplaced": "1111111-11111-4111-8111-111111111111",
    "U+FEFF before": `\ufeff${U}`,
    "U+FEFF after": `${U}\ufeff`,
    "U+200B before": `\u200b${U}`,
    "U+200B inside": `${U.slice(0, 10)}\u200b${U.slice(11)}`,
    "NBSP before": `\u00a0${U}`,
    "vertical tab before": `\v${U}`,
    "two ids": `${U} ${U}`,
    "an id and text": `${U} x`,
    "a line and then text": `${U}\nx`,
  };
  for (const [name, text] of Object.entries(refused)) assert.equal(matches(text), false, name);
});

/** The decision template under the grammar's rules (a list is true when it holds an item), for the two lists it reads. */
function decide(template, lists) {
  const truthy = (list) => Array.isArray(list) && list.length > 0;
  const match = template.match(/^\{% if (.+?) %\}(\w+)\{% elif (.+?) %\}(\w+)\{% else %\}(\w+)\{% endif %\}$/);
  assert.ok(match, "the template is one if/elif/else");
  const run = (condition) =>
    Function(
      "T", "matches", "campaignMatches",
      `return ${condition.replace(/\bnot\b/g, "!").replace(/\band\b/g, "&&").replace(/\bor\b/g, "||").replace(/(\w+)\|length/g, "$1.length").replace(/\b(matches|campaignMatches)\b(?!\.length)/g, "T($1)")};`,
    )(truthy, lists.matches, lists.campaignMatches);
  return run(match[1]) ? match[2] : run(match[3]) ? match[4] : match[5];
}

test("(3562) the three outcomes of the embedded drafting decision run to their own steps; only the drafted one goes on to the review and the sender step, the two stops end the run", () => {
  const copy = flow.$referenced_components["email-drafting-subflow"];
  const U = "11111111-1111-4111-8111-111111111111";
  const recipientPattern = DRAFTS["email-drafting-agent__uuid_match"].regex_pattern;
  const route = (recipients, campaign) => {
    const verdict = decide(DRAFTS["email-drafting-agent__check_inputs_predicate"].template, {
      matches: findall(recipientPattern, recipients),
      campaignMatches: findall(campaignPattern, campaign),
    });
    const branch = DRAFTS["email-drafting-agent__check_inputs"].mapping[verdict] ?? "default";
    const edge = copy.control_flow_connections.find((e) => e.from_node.$component_ref === "email-drafting-agent__check_inputs" && e.from_branch === branch);
    return { verdict, to: edge.to_node.$component_ref };
  };
  assert.deepEqual(DRAFTS["email-drafting-agent__check_inputs"].branches, ["default", "skip", "no_campaign"]);
  assert.deepEqual(route(U, U), { verdict: "present", to: "email-drafting-agent__draft" });
  assert.deepEqual(route(U, ` ${U}\n`), { verdict: "present", to: "email-drafting-agent__draft" });
  assert.deepEqual(route("", U), { verdict: "missing", to: "email-drafting-agent__inputs_missing" });
  assert.deepEqual(route("", ""), { verdict: "missing", to: "email-drafting-agent__inputs_missing" }, "the recipient list is asked first");
  for (const campaign of ["", "\ufeff", "\u200b", `\ufeff${U}`, `${U}a`, U.slice(1), 12345]) {
    assert.deepEqual(route(U, campaign), { verdict: "no_campaign", to: "email-drafting-agent__campaign_missing" }, JSON.stringify(campaign));
  }
  // The copy's own continuation: drafting runs on through its filing to the end, and the two stops go to the end at once.
  const next = (from) => copy.control_flow_connections.filter((e) => e.from_node.$component_ref === from).map((e) => e.to_node.$component_ref);
  // The drafts read is a stretch of generic steps (cinatra-ai/cinatra#5107): the filing follows its binding's ok branch,
  // and each of its refusals fails the run through run_refuse, a closing message behind it.
  assert.deepEqual(next("email-drafting-agent__draft"), ["email-drafting-agent__read_drafts_refs_wrap"]);
  assert.deepEqual(next("email-drafting-agent__read_drafts"), ["email-drafting-agent__read_drafts_branch"]);
  assert.deepEqual(
    copy.control_flow_connections.filter((e) => e.from_node.$component_ref === "email-drafting-agent__read_drafts_branch").map((e) => [e.from_branch, e.to_node.$component_ref]).sort(),
    [["default", "email-drafting-agent__read_drafts_refuse"], ["ok", "email-drafting-agent__file_drafts"]],
  );
  assert.deepEqual(next("email-drafting-agent__file_drafts"), ["email-drafting-agent__end"]);
  assert.deepEqual(next("email-drafting-agent__inputs_missing"), ["email-drafting-agent__end"]);
  assert.deepEqual(next("email-drafting-agent__campaign_missing"), ["email-drafting-agent__end"]);
  // Through the outreach: the copy hands its verdict out through its end, and the outreach branches on it. Only
  // the drafted outcome opens the review and goes on to the sender step; the two stops end the run after their
  // own plain ending, so the review never opens without bodies.
  assert.ok(
    copy.data_flow_connections.some(
      (e) => e.source_node.$component_ref === "email-drafting-agent__check_inputs_predicate" && e.source_output === "output" && e.destination_node.$component_ref === "email-drafting-agent__end" && e.destination_input === "output",
    ),
    "the copy does not hand out its verdict",
  );
  const outer = (from) => flow.control_flow_connections.filter((e) => e.from_node.$component_ref === from).map((e) => [e.to_node.$component_ref, e.from_branch ?? null]);
  assert.deepEqual(outer("drafts_flow"), [["drafts_outcome_branch", null]]);
  const branch = flow.$referenced_components.drafts_outcome_branch;
  const afterCopy = (verdict) => outer("drafts_outcome_branch").find(([, b]) => b === (branch.mapping[verdict] ?? "default"))[0];
  assert.equal(afterCopy(route(U, U).verdict), "drafts_review_gate");
  assert.equal(afterCopy(route("", U).verdict), "end");
  assert.equal(afterCopy(route(U, "").verdict), "end");
  assert.deepEqual(outer("drafts_review_gate"), [["sender_flow", null]]);
});

// The delivery pack does the same for its copy and for its send step, which the
// group hoists, with the steps of the test email in front of it (cinatra-ai/cinatra#4860), to the outreach's top level (tests/embedded-copies-cut-and-hoist.test.mjs
// generates both from the snapshot; here the committed flow is read).
test("(7) the delivery copy, the hoisted test email, the hoisted send and the hoisted read step are exactly what the delivery pack expects at the pinned commit", () => {
  const index = groupFor("email-delivery-subflow");
  assert.equal(list[index].commit, "ef4fb440878e51928c0ef8672a439144ffe75609");
  const copy = readFileSync(path.join(ROOT, "tests", "fixtures", "email-outreach-delivery-subflow.json"), "utf8");
  const send = readFileSync(path.join(ROOT, "tests", "fixtures", "email-outreach-delivery-send.json"), "utf8");
  assert.equal(serialize(withoutRecord(flow.$referenced_components["email-delivery-subflow"])), copy);
  assert.equal(serialize(flow.$referenced_components.send), send);
  const snapshot = JSON.parse(readFileSync(path.join(ROOT, list[index].snapshot), "utf8"));
  for (const { step, as } of list[index].hoist) assert.equal(serialize(flow.$referenced_components[as]), serialize(snapshot.$referenced_components[step]), as);
  assert.deepEqual(list[index].hoist, [
    { step: "test_address_gate", as: "test_address_gate", declared: [], blob: "e612b87977f33c5fc1af11d32268986128307ecf" },
    { step: "test_address_wrap", as: "test_address_wrap", declared: [], blob: "343e0d01503299c505a808f52baeb942e7cb9977" },
    { step: "test_address_check", as: "test_address_check", declared: [], blob: "9700170b9b8c7f2585fbd030394e1c51c243050f" },
    { step: "test_address_branch", as: "test_address_branch", declared: [], blob: "0d899cdefd3eaa7220956b377de962ee817756af" },
    { step: "test_address_refuse", as: "test_address_refuse", declared: [], blob: "d76b140cc56fa0ce073e5aef9be4fad280c1f6e9" },
    { step: "test_address_refused", as: "test_address_refused", declared: [], blob: "a5fa2723b08fd474256ca549f45b9223ca6ec2a1" },
    { step: "test_send", as: "test_send", declared: [], blob: "0bd8c457e2d797edd506d1562d942b555d615620" },
    { step: "test_items_used", as: "test_items_used", declared: [], blob: "c1cd26fed1ccd8c14290a758945a0a40f50eab7c" },
    { step: "test_sent_wrap", as: "test_sent_wrap", declared: [], blob: "50cf93811fb6139567cbd0b40370101b9d9739c7" },
    { step: "test_sent_check", as: "test_sent_check", declared: [], blob: "f080e87c2b603bce6a94e72003e2fd853e9245df" },
    { step: "test_sent_branch", as: "test_sent_branch", declared: [], blob: "940e05190e908fd787dac3e727af98578331ab02" },
    { step: "test_sent_refuse", as: "test_sent_refuse", declared: [], blob: "fb9ecb4405feb7b509a9ce2aad35ab208b2f2566" },
    { step: "test_sent_refused", as: "test_sent_refused", declared: [], blob: "759b05091bd35b3e1210c41ddfeed3fc7b4bb2fd" },
    { step: "test_confirm_gate", as: "test_confirm_gate", declared: [], blob: "5b72661bb48b0be71e2d0e34b153e8f2c7366a9d" },
    { step: "test_confirm_wrap", as: "test_confirm_wrap", declared: [], blob: "fad8f15a97a090e45fca544715fb724ba3f7210b" },
    { step: "test_confirm_check", as: "test_confirm_check", declared: [], blob: "1514b3bd0a46777afee7aaab1de8dec5a95316e3" },
    { step: "test_confirm_branch", as: "test_confirm_branch", declared: [], blob: "cf63b23e022eb457b4657865e6f23e4b3c02e13d" },
    { step: "test_confirm_refuse", as: "test_confirm_refuse", declared: [], blob: "4be34659fe015171e99a19984ddd284e093bcc80" },
    { step: "test_confirm_refused", as: "test_confirm_refused", declared: [], blob: "b66b5fe6307093e570214a10b8878ed8064b6673" },
    { step: "send", as: "send", declared: [], blob: "f92cf77bd8490fbb1e1d2ffcec6227e3f4e09882" },
    { step: "read_items_used", as: "read_items_used", declared: [], blob: "7ffc8c39211a40a0ca5443a6fd00a3c64badfb32" },
  ]);
});

/** The first place two values differ on each branch, as JSON Pointers: an array of another length is one place. */
function differingPlaces(a, b, at = "") {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const token = (key) => String(key).replaceAll("~", "~0").replaceAll("/", "~1");
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  if (object(a) && object(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
      Object.hasOwn(a, key) && Object.hasOwn(b, key)
        ? differingPlaces(a[key], b[key], `${at}/${token(key)}`)
        : [`${at}/${token(key)}`],
    );
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.flatMap((value, index) => differingPlaces(value, b[index], `${at}/${index}`));
  }
  return [at];
}

test("each copy records its child, the child's version and exactly the places its steps differ, with a reason", () => {
  for (const [index, group] of list.entries()) {
    const copy = flow.$referenced_components[group.copyId];
    const record = copy.metadata.cinatra;
    assert.equal(record.packageName, group.package, group.copyId);
    assert.match(record.packageVersion, /^\d+\.\d+\.\d+$/, group.copyId);
    assert.equal(record.packageVersion, group.version, group.copyId);
    assert.deepEqual(record.embeddedDifferences, group.differences, group.copyId);
    assert.equal(group.prefix, `${group.package.split("/")[1]}__`, group.copyId);
    for (const entry of record.embeddedDifferences) assert.ok(entry.reason.trim().length > 0, `${group.copyId} ${entry.step}`);

    // The copy's steps with the child's ids read back, against the child's steps.
    const childSteps = children[index].$referenced_components;
    const ids = new Set([
      ...Object.keys(childSteps),
      ...Object.keys(copy.$referenced_components).map((key) => key.slice(group.prefix.length)),
    ]);
    const back = (text) =>
      text.startsWith(group.prefix) && ids.has(text.slice(group.prefix.length)) ? text.slice(group.prefix.length) : text;
    const readBack = (value) => {
      if (typeof value === "string") return back(value);
      if (Array.isArray(value)) return value.map(readBack);
      if (value === null || typeof value !== "object") return value;
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [back(key), readBack(entry)]));
    };
    const copySteps = readBack(copy.$referenced_components);
    const found = [...new Set([...Object.keys(copySteps), ...Object.keys(childSteps)])].flatMap((step) =>
      Object.hasOwn(copySteps, step) && Object.hasOwn(childSteps, step)
        ? differingPlaces(copySteps[step], childSteps[step]).map((place) => `${step} ${place}`)
        : [`${step} `],
    );
    assert.deepEqual(
      found.sort(),
      record.embeddedDifferences.map((entry) => `${entry.step} ${entry.path}`).sort(),
      group.copyId,
    );
  }
});
