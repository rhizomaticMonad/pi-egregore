import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSource } from "../../../tests/load-source.mjs";
const { readImageAttachment, textMeUnavailable } = await loadSource(import.meta.url, "../attachment.ts");
import { MAX_ATTACHMENT_BYTES } from "../../../ops/text-me/message.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64");

async function scratch(t) {
	const dir = await mkdtemp(join(tmpdir(), "pi-text-me-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

test("a screenshot becomes a bounded PNG attachment", async t => {
	const dir = await scratch(t);
	const file = join(dir, "shot.png");
	await writeFile(file, PNG);
	const attachment = await readImageAttachment(file);
	assert.equal(attachment.name, "shot.png");
	assert.equal(attachment.mimeType, "image/png");
	assert.equal(attachment.data, PNG.toString("base64"));
});

test("the image reader rejects missing, empty, unsupported and oversized files", async t => {
	const dir = await scratch(t);
	await assert.rejects(readImageAttachment(join(dir, "missing.png")), /No image file/);
	const empty = join(dir, "empty.png"); await writeFile(empty, "");
	await assert.rejects(readImageAttachment(empty), /empty/);
	const gif = join(dir, "shot.gif"); await writeFile(gif, PNG);
	await assert.rejects(readImageAttachment(gif), /Unsupported image type/);
	const huge = join(dir, "huge.png"); await writeFile(huge, ""); await truncate(huge, MAX_ATTACHMENT_BYTES + 1);
	await assert.rejects(readImageAttachment(huge), /limit is 8 MB/);
});

test("text-me states produce the same guidance everywhere", () => {
	assert.match(textMeUnavailable(false, true), /\/textme on/);
	assert.match(textMeUnavailable(true, false), /not connected/);
	assert.equal(textMeUnavailable(true, true), undefined);
});
