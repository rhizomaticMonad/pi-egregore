/**
 * Outbound text-me message frame.
 *
 * Shared by the Pi client and the gateway so the wire shape, attachment limits
 * and MIME allowlist cannot drift. The gateway acks with
 * `{ type: "sent", id, messageId }` or `{ type: "error", id, message }`.
 */

export const MESSAGE_TYPE = "message";
export const MAX_TEXT = 4000;
export const MAX_ATTACHMENTS = 1;
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
/** Base64 plus JSON overhead. The WebSocket server uses this as maxPayload. */
export const MAX_FRAME_BYTES = 12 * 1024 * 1024;
export const ALLOWED_ATTACHMENT_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);

const ID = /^[A-Za-z0-9._:-]{1,200}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function nonEmpty(value, max) {
	return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

/** Decoded byte length, or undefined when `data` is not clean base64. */
export function attachmentBytes(data) {
	if (typeof data !== "string" || !BASE64.test(data)) return undefined;
	try { return Buffer.from(data, "base64").length; } catch { return undefined; }
}

export function isTextMeMessage(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const message = value;
	if (message.type !== MESSAGE_TYPE || message.version !== 1 || !ID.test(message.id ?? "") ||
		!nonEmpty(message.text, MAX_TEXT)) return false;
	const attachments = message.attachments ?? [];
	if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS) return false;
	return attachments.every((item) => {
		if (!item || typeof item !== "object" || Array.isArray(item)) return false;
		if (!nonEmpty(item.name, 120) || CONTROL.test(item.name)) return false;
		if (!ALLOWED_ATTACHMENT_TYPES.includes(item.mimeType)) return false;
		const size = attachmentBytes(item.data);
		return size !== undefined && size > 0 && size <= MAX_ATTACHMENT_BYTES;
	});
}
