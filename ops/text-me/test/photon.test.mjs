import assert from "node:assert/strict";
import { test } from "node:test";
import { createPhoton } from "../photon.mjs";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";

function fakeSdk() {
	const sent = [];
	const app = { messages: (async function* () {})(), stop: async () => {} };
	const space = { send: async (...content) => { sent.push(content); return content.length > 1 ? content.map((_, i) => ({ id: `m${i}` })) : { id: "m0" }; } };
	const sdk = {
		sent,
		Spectrum: async () => app,
		imessage: Object.assign(() => ({
			user: async () => ({ id: "+15550000000" }),
			space: { create: async () => space },
		}), { config: () => ({}) }),
		text: text => ({ kind: "text", text }),
		attachment: (input, options) => ({ kind: "attachment", input, options }),
	};
	return sdk;
}

const config = { projectId: "unused", projectSecret: "unused", phone: "+15550000000" };

test("Photon sends a text-only message as text", async () => {
	const sdk = fakeSdk();
	const photon = await createPhoton({ config, onMessage() {}, sdk });
	const result = await photon.send("hello");
	assert.deepEqual(sdk.sent[0], ["hello"]);
	assert.equal(result.id, "m0");
});

test("Photon builds one text part and one inline attachment part for a screenshot", async () => {
	const sdk = fakeSdk();
	const photon = await createPhoton({ config, onMessage() {}, sdk });
	const result = await photon.send("caption", { attachments: [{ name: "shot.png", mimeType: "image/png", data: PNG }] });
	const parts = sdk.sent[0];
	assert.equal(parts.length, 2);
	assert.deepEqual(parts[0], { kind: "text", text: "caption" });
	assert.equal(parts[1].kind, "attachment");
	assert.equal(parts[1].options.name, "shot.png");
	assert.equal(parts[1].options.mimeType, "image/png");
	assert.equal(parts[1].input.toString("base64"), PNG);
	assert.deepEqual(result.messages.map(message => message.id), ["m0", "m1"]);
});
