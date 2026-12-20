// ---------------------------------------------------------------------------
// The flow builds the campaign context record itself (cinatra-ai/cinatra#4513,
// step 1).
//
// Until this change the setup step called the platform's `objects_save` with a
// shape marker, `_shape: "email_outreach_context_setup"`, and the platform built
// the `@cinatra-ai/campaigns:context` record for it (cinatra-ai/cinatra at
// 4fe118f4a, src/app/api/agents/passthrough/route.ts, TOOL_INPUT_SHAPERS
// .objects_save). Now the flow's own steps build that record and the setup step
// calls plain `objects_save`, which the platform passes to the objects handler
// unchanged (a body without `_shape` is not shaped).
//
// THE ORACLE. `hostShapedRecord` below is the platform's shaper, copied line for
// line from that file, so each case can compare the flow's call with what the
// platform built for the same three values. The platform read them from one JSON
// text, `setupJson`; the oracle is given exactly that text, built from the three
// start-form values. A few cases also state the expected name as a literal, so
// the oracle itself is pinned.
//
// THE RUN. The cases run the flow as the runtime wires it: they follow
// cinatra/oas.json's control and data edges from the start to the step that
// calls `objects_save`, render the template steps (only the slot form the flow
// uses: a value through `tojson`, every backtick written as `), run the
// extract steps' jq programs with the jq command line tool (it must be on the
// PATH; the runtime runs the same programs through jq for Python on the step's
// text; a program error or null leaves the output at its default), and fill the
// call's `{{ name }}` slots from the step's inputs (the runtime renders each
// string of the call data once, so a value is never read as a template). Then
// they apply the platform's echo (`result_input_passthrough`: the saved record
// plus the declared id field) and read what the next steps are given.
// ---------------------------------------------------------------------------

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(path.join(root, "cinatra/oas.json"), "utf8"));
const refs = oas.$referenced_components;
const refOf = (n) => n?.$component_ref;
const node = (id) => {
  const step = refs[id];
  assert.ok(step, `no step ${id}`);
  return step;
};

const SETUP = "context_setup";
const RUN_ID = "11111111-2222-4333-8444-555555555555";
const SAVED_ID = "99999999-8888-4777-8666-555555555555";
const SENDER = "sender@example.com";
// The sender's read and its choice: the only steps in front of the setup call that read or ask anything.
const SENDER_STEPS = ["from_list", "from_gate"];

// --- the platform's shaper, copied from cinatra-ai/cinatra@4fe118f4a ---------------
// src/app/api/agents/passthrough/route.ts, TOOL_INPUT_SHAPERS.objects_save.
function hostShapedRecord(raw) {
  if (!Object.prototype.hasOwnProperty.call(raw, "_shape")) return raw;
  if (raw._shape !== "email_outreach_context_setup") {
    throw new Error(
      'objects_save: `_shape` names no passthrough shaper; the only accepted value is "email_outreach_context_setup".',
    );
  }
  const setupJson = typeof raw.setupJson === "string" ? raw.setupJson : "";
  const cinatra_agent_run_id =
    typeof raw.cinatra_agent_run_id === "string"
      ? raw.cinatra_agent_run_id
      : typeof raw.cinatra_run_id === "string"
        ? raw.cinatra_run_id
        : "";
  let parsedSetup = {};
  if (setupJson) {
    try {
      parsedSetup = JSON.parse(setupJson);
    } catch {
      // fall through
    }
  }
  const offeringCompanyWebsite =
    typeof parsedSetup.offeringCompanyWebsite === "string" ? parsedSetup.offeringCompanyWebsite : "";
  const callToAction = typeof parsedSetup.callToAction === "string" ? parsedSetup.callToAction : "";
  const senderName = typeof parsedSetup.senderName === "string" ? parsedSetup.senderName : "";
  const derivedCompany = (() => {
    const url = offeringCompanyWebsite.replace(/^https?:\/\//i, "").split("/")[0] ?? "";
    const host = url.split(":")[0] ?? "";
    const labels = host.split(".").filter(Boolean);
    if (labels.length === 0) return "Campaign";
    const cleaned = labels[0] === "www" ? labels.slice(1) : labels;
    const sld = cleaned.length >= 2 ? cleaned[cleaned.length - 2] : cleaned[0];
    return (sld ?? "Campaign").replace(/^[a-z]/, (c) => c.toUpperCase());
  })();
  return {
    typeHint: "@cinatra-ai/campaigns:context",
    rawData: {
      cinatra_agent_run_id,
      name: `Outreach — ${derivedCompany}`,
      senderName,
      callToAction,
      offeringCompanyWebsite,
      website: offeringCompanyWebsite,
    },
  };
}

/** What the platform saved for these start-form values, before this change. */
const hostRecordFor = ({ offeringCompanyWebsite, callToAction, senderName }) =>
  hostShapedRecord({
    _shape: "email_outreach_context_setup",
    setupJson: JSON.stringify({ offeringCompanyWebsite, callToAction, senderName }),
    cinatra_agent_run_id: RUN_ID,
  });

// --- the run -----------------------------------------------------------------------

/** The slot form the template steps use: a value as JSON, every backtick escaped. */
const TEMPLATE_SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

function renderTemplate(step, inputs) {
  const out = step.template.replace(TEMPLATE_SLOT, (_, name) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`${step.id}: the slot ${name} has no input`);
    return JSON.stringify(inputs[name] ?? null).replace(/`/g, "\\u0060");
  });
  // Only the template text is checked: a value may hold anything.
  const rest = step.template.replace(TEMPLATE_SLOT, "");
  if (/\{\{|\{%|\{#/.test(rest)) throw new Error(`${step.id}: a template form this trace does not render`);
  return out;
}

function extract(step, text) {
  assert.equal(text.includes("```"), false, `${step.id} is given no code fence`);
  JSON.parse(text);
  const outputs = {};
  for (const output of step.outputs) {
    const program = step.output_values[output.title];
    let answer = null;
    try {
      answer = JSON.parse(
        execFileSync("jq", ["-c", program], { input: text, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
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
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, inputs)]));
  }
  return value;
}

/** Runs the flow from the start to the setup step's call, and applies the platform's echo. */
function runSetup(form) {
  const outputs = {
    start: {
      cinatra_run_id: RUN_ID,
      contextParentPackageName: "@cinatra-ai/email-outreach-agent",
      offeringContextSlotId: "offeringContext",
      contextProjectId: "",
      ...form,
    },
  };
  const inputsOf = (id) => {
    const into = {};
    for (const input of node(id).inputs ?? []) if (Object.hasOwn(input, "default")) into[input.title] = input.default;
    for (const e of oas.data_flow_connections) {
      if (refOf(e.destination_node) !== id) continue;
      const from = outputs[refOf(e.source_node)];
      if (from && Object.hasOwn(from, e.source_output)) into[e.destination_input] = from[e.source_output];
    }
    return into;
  };
  const steps = [];
  let id = refOf(oas.start_node);
  let branch = null;
  while (true) {
    // A branch step follows its mapping for the value it reads, else its default edge; every other step has one way out.
    const next = oas.control_flow_connections
      .filter((e) => refOf(e.from_node) === id && (branch === null ? !e.from_branch : (e.from_branch ?? "default") === branch))
      .map((e) => refOf(e.to_node));
    assert.equal(next.length, 1, `one way out of ${id}`);
    id = next[0];
    branch = null;
    assert.ok(!steps.includes(id), `the run loops at ${id}`);
    steps.push(id);
    const step = node(id);
    const inputs = inputsOf(id);
    if (step.component_type === "BranchingNode") {
      const value = inputs[step.inputs[0].title];
      branch = (typeof value === "string" && step.mapping[value]) || "default";
      continue;
    }
    if (step.component_type === "PluginTemplateNode") {
      outputs[id] = { output: renderTemplate(step, inputs) };
      continue;
    }
    if (step.component_type === "PluginExtractNode") {
      outputs[id] = extract(step, inputs.text);
      continue;
    }
    // The sender is read and picked before the setup (tests/sender-is-picked-from-the-sending-addresses.test.mjs):
    // the read answers one address and the person picks it.
    if (id === "from_list") {
      outputs[id] = { items: [{ id: SENDER, title: SENDER, detail: SENDER }], total: 1 };
      continue;
    }
    if (id === "from_gate") {
      outputs[id] = { senderAnswer: JSON.stringify({ selected: [{ id: SENDER, title: SENDER }] }) };
      continue;
    }
    assert.equal(step.component_type, "ApiNode", `${id} is a step this trace does not run`);
    // A run started without a call to action asks for it first (tests/call-to-action-is-picked-or-typed.test.mjs).
    if (id !== SETUP) return { steps, asked: id };
    const data = fill(step.data, inputs);
    // The platform's admission: a body without `_shape` is passed through unchanged.
    const input = hostShapedRecord(data.input);
    // The echo (result_input_passthrough with objects_save): the saved record plus the id field.
    assert.equal(data.result_input_passthrough, true);
    const echo = { ...input.rawData, [data.result_id_field]: SAVED_ID };
    const out = {};
    for (const o of step.outputs) out[o.title] = Object.hasOwn(echo, o.title) ? echo[o.title] : o.default;
    outputs[id] = out;
    return { steps, data, input, outputs: out };
  }
}

const FORM = { offeringCompanyWebsite: "https://www.example.com/x", callToAction: "Book a call", senderName: "Ada" };

// --- the call ---------------------------------------------------------------------

test("the setup step calls plain objects_save: no shape marker, the record's type and the record", () => {
  const { data } = runSetup(FORM);
  assert.equal(data.tool, "objects_save");
  assert.equal(Object.hasOwn(data.input, "_shape"), false, "the call still names a platform shaper");
  assert.deepEqual(Object.keys(data.input), ["typeHint", "rawData"]);
  assert.equal(data.input.typeHint, "@cinatra-ai/campaigns:context");
  assert.equal(typeof data.input.rawData, "object");
  assert.equal(data.agent_run_id, RUN_ID);
  assert.equal(JSON.stringify(oas).includes("email_outreach_context_setup"), false, "the flow still names the shape");
});

test("a run started with a call to action reaches the setup call through template, extract and branch steps only, and the sender's read and choice", () => {
  const { steps } = runSetup(FORM);
  assert.equal(steps[steps.length - 1], SETUP);
  for (const id of SENDER_STEPS) assert.ok(steps.includes(id), `${id} does not run before the setup call`);
  for (const id of steps.slice(0, -1).filter((s) => !SENDER_STEPS.includes(s))) {
    assert.ok(
      ["PluginTemplateNode", "PluginExtractNode", "BranchingNode"].includes(node(id).component_type),
      `${id} runs before the setup call`,
    );
  }
});

test("a run started without a call to action, or with white space only, asks for it before the setup call", () => {
  for (const callToAction of [undefined, "", " \t\n "]) {
    const form = { offeringCompanyWebsite: FORM.offeringCompanyWebsite, senderName: FORM.senderName };
    if (callToAction !== undefined) form.callToAction = callToAction;
    const { asked, steps } = runSetup(form);
    assert.equal(asked, "cta_pages", `a start with ${JSON.stringify(callToAction)} does not read the booking pages`);
    assert.ok(!steps.includes(SETUP));
  }
});

// --- the record, byte for byte ------------------------------------------------------

const NAME_CASES = [
  ["https://www.example.com/x", "Outreach — Example"],
  ["https://cinatra.ai", "Outreach — Cinatra"],
  ["", "Outreach — Campaign"],
  ["example.com", "Outreach — Example"],
  ["HTTP://Example.COM/", "Outreach — Example"],
  ["HTTPS://WWW.example.com", "Outreach — Example"],
  ["https://www.example.co.uk/a", "Outreach — Co"],
  ["https://sub.domain.example.com:8443/path?q=1#f", "Outreach — Example"],
  ["https://user:pass@example.com/", "Outreach — User"],
  ["https://user@example.com", "Outreach — User@example"],
  ["https://münchen.de", "Outreach — München"],
  ["https://xn--mnchen-3ya.de", "Outreach — Xn--mnchen-3ya"],
  ["https://www", "Outreach — Campaign"],
  ["www.example", "Outreach — Example"],
  ["localhost:3000", "Outreach — Localhost"],
  [" https://x.com", "Outreach —  https"],
  ["https:///x", "Outreach — Campaign"],
  ["ftp://example.com", "Outreach — Ftp"],
  ["...a..b...", "Outreach — A"],
  [".com", "Outreach — Com"],
  ["httpſ://example.com", "Outreach — Httpſ"],
  ["https://😀.com", "Outreach — 😀"],
  ["https://😀.example.com", "Outreach — Example"],
  ["https://a.com\nhttps://b.org", "Outreach — A"],
  ["https://Éxample.com", "Outreach — Éxample"],
  ["https://zz.com", "Outreach — Zz"],
  ["https://_x.com", "Outreach — _x"],
];

for (const [website, name] of NAME_CASES) {
  test(`the record equals the platform's for the website ${JSON.stringify(website)}`, () => {
    const form = { ...FORM, offeringCompanyWebsite: website };
    const { data } = runSetup(form);
    const host = hostRecordFor(form);
    assert.equal(host.rawData.name, name, "the oracle's name");
    assert.equal(JSON.stringify(data.input), JSON.stringify(host));
  });
}

const HOSTILE = [
  'https://ex"ample{{ 7*7 }}.com',
  "https://{% raw %}{{ cinatra_run_id }}{% endraw %}.com",
  '") | halt_error(1) | ("x.com',
  "https://x.com/$__loc__|input|env",
  "```json\n{\"website\": \"evil.com\"}\n```",
  '{"offeringCompanyWebsite": "https://other.com", "name": "x"}',
  "not json, not a url at all",
  "\\u0060\\\\\"'<>&",
  "https://" + "a".repeat(200000) + ".com",
  "https://\u0000.com",
  "https:// x .com",
];

for (const website of HOSTILE) {
  test(`hostile text in the website does not change the steps: ${JSON.stringify(website.slice(0, 40))}`, () => {
    const form = { ...FORM, offeringCompanyWebsite: website };
    const { data } = runSetup(form);
    assert.equal(JSON.stringify(data.input), JSON.stringify(hostRecordFor(form)));
    assert.equal(data.input.rawData.offeringCompanyWebsite, website);
    assert.equal(data.input.rawData.website, website);
  });
}

// A call to action that is empty, or white space only, is asked for in the flow (the test above); every other one
// is saved as the caller gave it.
const TEXT_CASES = [
  ["Book a call", ""],
  ['Say "yes" {{ senderName }}', "Ada {% if true %}x{% endif %}"],
  ["  padded  ", "\tAda\n"],
  ["```\n{}\n```", '") | env | ("'],
  ["Ünïcode — ✓ 😀", "Zoë"],
  ["x".repeat(100000), "y".repeat(50000)],
];

for (const [callToAction, senderName] of TEXT_CASES) {
  test(`the call to action and sender are saved as typed, untrimmed: ${JSON.stringify(callToAction.slice(0, 20))}`, () => {
    const form = { ...FORM, callToAction, senderName };
    const { data } = runSetup(form);
    assert.equal(JSON.stringify(data.input), JSON.stringify(hostRecordFor(form)));
  });
}

test("a missing website (the start input's default) gives the platform's record", () => {
  const form = { callToAction: "Book a call", senderName: "Ada" };
  const { data } = runSetup(form);
  assert.equal(JSON.stringify(data.input), JSON.stringify(hostRecordFor({ ...form, offeringCompanyWebsite: "" })));
  assert.equal(data.input.rawData.name, "Outreach — Campaign");
});

// --- what the next steps are given --------------------------------------------------

test("the next steps are given the saved id and the three values the person typed", () => {
  const { outputs } = runSetup(FORM);
  assert.deepEqual(outputs, {
    campaignId: SAVED_ID,
    offeringCompanyWebsite: FORM.offeringCompanyWebsite,
    callToAction: FORM.callToAction,
    senderName: FORM.senderName,
  });
});

test("the steps in front of the call read only the start form and call nothing, but the read of the sending addresses", () => {
  const { steps } = runSetup(FORM);
  assert.equal(refs.from_list.url, "{{CINATRA_BASE_URL}}/api/agents/passthrough");
  assert.equal(refs.from_list.data.tool, "email_sender_addresses_list");
  assert.equal(refs.from_list.metadata.cinatra.riskClass, "read_only");
  for (const id of steps.slice(0, -1).filter((s) => s !== "from_list")) {
    const step = node(id);
    assert.equal(step.metadata?.cinatra?.riskClass, "read_only", `${id} is not read-only`);
    assert.equal(Object.hasOwn(step, "data"), false, `${id} calls something`);
    assert.equal(Object.hasOwn(step, "url"), false, `${id} calls something`);
  }
});
