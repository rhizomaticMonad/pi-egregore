import assert from "node:assert/strict";
import test from "node:test";
import type { AttentionLine } from "pi-agent-contracts/attention";
import type { QuestionDef } from "../extensions/ask-user-question/domain.ts";
import { attentionQuestionFromDef, parseBatchRemote, parseSingleRemote } from "../extensions/ask-user-question/remote-answer.ts";

const options = [
	{ label: "SQLite", value: "sqlite", description: "Single file" },
	{ label: "JSON file", value: "json", tradeoff: "Easy to inspect" },
];
const single: QuestionDef = { question: "Which storage?", mode: "single-select", options };
const multi: QuestionDef = { question: "Which backends?", mode: "multi-select", options };
const text: QuestionDef = { question: "Name the service.", mode: "text", options: [] };

test("single choice maps numbers, labels, other and notes", () => {
	assert.deepEqual(parseSingleRemote(single, "1"), { kind: "answer", answer: { type: "option", label: "SQLite", value: "sqlite", index: 1 } });
	assert.deepEqual(parseSingleRemote(single, "json file"), { kind: "answer", answer: { type: "option", label: "JSON file", value: "json", index: 2 } });
	assert.deepEqual(parseSingleRemote(single, "other: DuckDB"), { kind: "answer", answer: { type: "other", label: "DuckDB", value: "DuckDB" } });
	assert.deepEqual(parseSingleRemote(single, "1\nnote: because it is local"), {
		kind: "answer", answer: { type: "option", label: "SQLite", value: "sqlite", index: 1 }, note: "because it is local",
	});
	assert.deepEqual(parseSingleRemote(single, "DuckDB"), { kind: "answer", answer: { type: "other", label: "DuckDB", value: "DuckDB" } });
});

test("single choice keeps control words and rejects a multi answer", () => {
	assert.deepEqual(parseSingleRemote(single, "skip"), { kind: "skip" });
	assert.deepEqual(parseSingleRemote(single, "ask: what is the difference?"), { kind: "clarification", text: "what is the difference?" });
	assert.deepEqual(parseSingleRemote(single, "regenerate"), { kind: "regenerate" });
	assert.equal(parseSingleRemote(single, "1,2").kind, "error");
	assert.equal(parseSingleRemote(single, "").kind, "error");
});

test("multi choice splits numbers, labels and other", () => {
	const first = parseSingleRemote(multi, "1, 2");
	assert.equal(first.kind, "answer");
	if (first.kind === "answer") assert.deepEqual(first.answer, [
		{ type: "option", label: "SQLite", value: "sqlite", index: 1 },
		{ type: "option", label: "JSON file", value: "json", index: 2 },
	]);
	const second = parseSingleRemote(multi, "SQLite and JSON file");
	assert.equal(second.kind, "answer");
	if (second.kind === "answer") assert.equal((second.answer as unknown[]).length, 2);
	assert.deepEqual(parseSingleRemote(multi, "other: DuckDB"), { kind: "answer", answer: [{ type: "other", label: "DuckDB", value: "DuckDB" }] });
	assert.equal(parseSingleRemote(multi, "Redis").kind, "error");
	assert.equal(parseSingleRemote(multi, "1,1").kind, "answer");
});

test("free text is the answer, with control words still available", () => {
	assert.deepEqual(parseSingleRemote(text, "gateway.internal"), { kind: "answer", answer: "gateway.internal" });
	assert.deepEqual(parseSingleRemote(text, "skip"), { kind: "skip" });
	assert.deepEqual(parseSingleRemote(text, "ask: which region?"), { kind: "clarification", text: "which region?" });
});

test("batch requires every line exactly once", () => {
	const definitions = [single, text];
	const complete: AttentionLine[] = [{ index: 0, text: "1" }, { index: 1, text: "gateway" }];
	const parsed = parseBatchRemote(definitions, complete);
	assert.equal(parsed.kind, "answers");
	if (parsed.kind === "answers") {
		assert.deepEqual(parsed.answers[0], { questionIndex: 0, answer: { type: "option", label: "SQLite", value: "sqlite", index: 1 } });
		assert.deepEqual(parsed.answers[1], { questionIndex: 1, answer: "gateway" });
	}
	const missing = parseBatchRemote(definitions, [{ index: 0, text: "1" }]);
	assert.equal(missing.kind, "error");
	if (missing.kind === "error") assert.match(missing.message, /Q2/);
	const duplicate = parseBatchRemote(definitions, [{ index: 0, text: "1" }, { index: 0, text: "2" }]);
	assert.equal(duplicate.kind, "error");
	const outside = parseBatchRemote(definitions, [{ index: 0, text: "1" }, { index: 1, text: "x" }, { index: 2, text: "y" }]);
	assert.equal(outside.kind, "error");
});

test("batch supports an explicit skip and a clarification", () => {
	const definitions = [single, text];
	const skipped = parseBatchRemote(definitions, [{ index: 0, text: "skip" }, { index: 1, text: "gateway" }]);
	assert.equal(skipped.kind, "answers");
	if (skipped.kind === "answers") assert.deepEqual(skipped.answers[0], { questionIndex: 0, answer: null, skipped: true });
	const clarification = parseBatchRemote(definitions, [{ index: 0, text: "ask: which one is faster?" }, { index: 1, text: "gateway" }]);
	assert.equal(clarification.kind, "clarification");
	if (clarification.kind === "clarification") assert.equal(clarification.index, 0, "the active question is the one that asked back");
});

test("attention question mapping preserves choices and batch position", () => {
	const mapped = attentionQuestionFromDef(single, { id: "call:1", source: "consult", batch: { index: 1, count: 2 } });
	assert.equal(mapped.id, "call:1");
	assert.equal(mapped.source, "consult");
	assert.equal(mapped.mode, "single-select");
	assert.equal(mapped.urgency, "blocking");
	assert.deepEqual(mapped.batch, { index: 1, count: 2 });
	assert.deepEqual(mapped.options, [
		{ label: "SQLite", value: "sqlite", description: "Single file" },
		{ label: "JSON file", value: "json", tradeoff: "Easy to inspect" },
	]);
});
