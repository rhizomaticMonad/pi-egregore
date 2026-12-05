export interface TextMeAttachment {
	name: string;
	mimeType: string;
	/** Raw base64 image bytes. */
	data: string;
}

export interface TextMeMessage {
	type: "message";
	version: 1;
	id: string;
	text: string;
	attachments?: TextMeAttachment[];
}

export const MESSAGE_TYPE: "message";
export const MAX_TEXT: number;
export const MAX_ATTACHMENTS: number;
export const MAX_ATTACHMENT_BYTES: number;
export const MAX_FRAME_BYTES: number;
export const ALLOWED_ATTACHMENT_TYPES: readonly string[];

export function attachmentBytes(data: unknown): number | undefined;
export function isTextMeMessage(value: unknown): value is TextMeMessage;
