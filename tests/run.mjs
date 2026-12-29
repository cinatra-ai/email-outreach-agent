// Test entry point.
//
// Deliberately does NOT use `node --test <path>`: this repo's CI invokes
// `pnpm test --if-present`, and pnpm appends `--if-present` to the script's
// argv while not expanding globs the way an interactive shell does. Under
// `node --test` that combination silently resolved to ZERO test files and
// still exited 0 — a green step that ran nothing.
//
// Importing the suites here instead makes the run independent of argv: the
// node:test harness executes every registered test in-process and sets a
// non-zero exit code if any of them fails. Extra arguments are ignored.
//
// Add a suite by importing it below.

import "./flow-contract.test.mjs";
import "./lifecycle-d-w6-declaration.test.mjs";
import "./lifecycle-d-w8-flow.test.mjs";
import "./oas-bridge-output-declarations.test.mjs";
import "./wayflow-mount-contract.test.mjs";
import "./embedded-copy-parity.test.mjs";
import "./embedded-copies-cut-and-hoist.test.mjs";
import "./recipient-filing.test.mjs";
import "./review-gates-reach-their-screens.test.mjs";
import "./recipient-removals-are-applied.test.mjs";
import "./drafts-reach-their-review.test.mjs";
import "./send-receives-the-pinned-bodies.test.mjs";
import "./send-is-the-released-top-level-step.test.mjs";
import "./context-setup-builds-the-record.test.mjs";
import "./drafts-review-at-the-root.test.mjs";
import "./call-to-action-is-picked-or-typed.test.mjs";
import "./sender-addresses-by-data-source.test.mjs";
import "./test-address-with-a-file.test.mjs";
