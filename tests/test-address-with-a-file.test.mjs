// ---------------------------------------------------------------------------
// A test address typed with an attached file is the typed address
// (cinatra-ai/cinatra#7570) - zero-dependency but for the jq command line tool,
// runs under tests/run.mjs.
//
// The application sends {"text", "attachments"} for an answer with a file. This
// suite runs the outreach flow's own steps from the address gate to the test
// send or the refusal: the template in the one slot form it uses, the extract
// step's jq programs, and the branch by its mapping and the flow's edges.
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
const refOf = (value) => value.$component_ref;

const RECIPIENTS = [{ artifactId: "a-1", name: "Ada", email: "ada@example.test", company: "One", subject: "First" }];
const BODIES = [{ artifactId: "a-1", representationRevisionId: "r-1", contactId: "c-1", recipientEmail: "ada@example.test", subject: "First" }];

const withFile = (text) => JSON.stringify({
  text,
  attachments: [{ artifactId: "file-1", representationRevisionId: "file-rev-1", digest: "sha256:0", mime: "text/plain", originKind: "upload" }],
});

const SLOT = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\|\s*tojson\s*\|\s*replace\('`',\s*'\\\\u0060'\)\s*\}\}/g;

/** The step the run reaches with this answer at the address gate, and what the check gives it. */
function answered(address) {
  const wrap = refs.test_address_wrap;
  const values = { address, recipients: RECIPIENTS, bodies: BODIES };
  assert.doesNotMatch(wrap.template.replace(SLOT, ""), /\{\{|\{%/, "the template has a form this suite does not render");
  const text = wrap.template.replace(SLOT, (_, name) => {
    assert.ok(Object.hasOwn(values, name), `the template reads ${name}, which this suite does not give`);
    return JSON.stringify(values[name]).replace(/`/g, "\\u0060");
  });
  const check = refs.test_address_check;
  const out = Object.fromEntries(check.outputs.map(({ title, default: fallback }) => {
    try {
      const read = JSON.parse(execFileSync("jq", ["-c", check.output_values[title]], { input: text, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }));
      return [title, read ?? fallback];
    } catch {
      return [title, fallback];
    }
  }));
  const branch = refs.test_address_branch.mapping[out.verdict] ?? "default";
  const next = oas.control_flow_connections.filter((e) => refOf(e.from_node) === "test_address_branch" && (e.from_branch ?? "default") === branch);
  assert.equal(next.length, 1);
  return { at: refOf(next[0].to_node), ...out };
}

test("a test address typed with an attached file is the typed address", () => {
  const plain = answered(" me@example.test ");
  assert.equal(plain.at, "test_send");
  assert.equal(plain.recipients[0].email, "me@example.test");
  assert.deepEqual(answered(withFile(" me@example.test ")), plain);
});

test("a wrong test address is refused with the same sentence, with a file as without one", () => {
  for (const [address, sentence] of [
    ["", "No test address was given, so nothing is sent."],
    ["me@example", "The test address is not one email address, so nothing is sent."],
    ["ada@example.test", "The test address is the address of a recipient of these emails, so nothing is sent. Use an address that is not on the list."],
  ]) {
    for (const sent of [address, withFile(address)]) {
      const { at, sentence: said } = answered(sent);
      assert.deepEqual([at, said], ["test_address_refuse", sentence], sent);
    }
  }
});
