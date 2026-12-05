import assert from "node:assert/strict";
import { test } from "node:test";
import {
	ALLOWED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, MAX_TEXT, attachmentBytes, isTextMeMessage,
} from "../message.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";

function message(overrides = {}) {
	return { type: "message", version: 1, id: "msg-1", text: "Here is the screenshot", ...overrides };
}

test("a text-me message accepts bounded text and one allowed image", () => {
	const text = message();
	assert.equal(isTextMeMessage(text), true);
	assert.equal(isTextMeMessage({ ...text, attachments: [{ name: "shot.png", mimeType: "image/png", data: PNG }] }), true);
	assert.equal(isTextMeMessage({ ...text, attachments: [{ name: "shot.jpg", mimeType: "image/jpeg", data: "aGk=" }] }), true);
	assert.deepEqual(ALLOWED_ATTACHMENT_TYPES, ["image/png", "image/jpeg", "image/webp"]);
});

test("text-me rejects the wrong shape, empty text and unbounded ids", () => {
	assert.equal(isTextMeMessage(null), false);
	assert.equal(isTextMeMessage([]), false);
	assert.equal(isTextMeMessage(message({ type: "attention" })), false);
	assert.equal(isTextMeMessage(message({ version: 2 })), false);
	assert.equal(isTextMeMessage(message({ id: "" })), false);
	assert.equal(isTextMeMessage(message({ id: "x".repeat(201) })), false);
	assert.equal(isTextMeMessage(message({ text: "" })), false);
	assert.equal(isTextMeMessage(message({ text: " ".repeat(2) })), false);
	assert.equal(isTextMeMessage(message({ text: "x".repeat(MAX_TEXT + 1) })), false);
});

test("text-me rejects unsupported, empty and oversized attachments", () => {
	const base = message({ attachments: [{ name: "shot.png", mimeType: "image/png", data: PNG }] });
	assert.equal(isTextMeMessage({ ...base, attachments: [{ ...base.attachments[0], mimeType: "image/gif" }] }), false);
	assert.equal(isTextMeMessage({ ...base, attachments: [{ ...base.attachments[0], name: "" }] }), false);
	assert.equal(isTextMeMessage({ ...base, attachments: [{ ...base.attachments[0], name: "bad\nname.png" }] }), false);
	assert.equal(isTextMeMessage({ ...base, attachments: [{ ...base.attachments[0], data: "" }] }), false);
	assert.equal(isTextMeMessage({ ...base, attachments: [{ ...base.attachments[0], data: "not base64" }] }), false);
	assert.equal(isTextMeMessage({ ...base, attachments: [base.attachments[0], base.attachments[0]] }), false);
	const huge = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64");
	assert.equal(isTextMeMessage({ ...base, attachments: [{ ...base.attachments[0], data: huge }] }), false);
	assert.equal(attachmentBytes(PNG), 68);
	assert.equal(attachmentBytes("not base64"), undefined);
});
