import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, resolve } from "node:path";
import {
	ALLOWED_ATTACHMENT_TYPES, MAX_ATTACHMENT_BYTES, type TextMeAttachment,
} from "../../ops/text-me/message.mjs";

const MIME: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
};

export function imageMimeType(file: string): string | undefined {
	const mime = MIME[extname(file).toLowerCase()];
	return mime && ALLOWED_ATTACHMENT_TYPES.includes(mime) ? mime : undefined;
}

/** The one sentence a tool or command uses when text-me cannot send. */
export function textMeUnavailable(enabled: boolean, connected: boolean): string | undefined {
	if (!enabled) return "Text-me is off. Run /textme on first.";
	if (!connected) return "Text-me is not connected. Run /textme on and check /textme status.";
	return undefined;
}

/** Read one local screenshot into the bounded base64 attachment envelope. */
export async function readImageAttachment(file: string, cwd = process.cwd()): Promise<TextMeAttachment> {
	const path = file.startsWith("~/") ? resolve(homedir(), file.slice(2)) : resolve(cwd, file);
	const info = await stat(path).catch(() => undefined);
	if (!info?.isFile()) throw new Error(`No image file at ${file}.`);
	if (info.size <= 0) throw new Error(`The image at ${file} is empty.`);
	if (info.size > MAX_ATTACHMENT_BYTES) {
		throw new Error(`The image is ${Math.ceil(info.size / 1024 / 1024)} MB; the limit is 8 MB. Resize it before sending.`);
	}
	const mimeType = imageMimeType(path);
	if (!mimeType) throw new Error("Unsupported image type; use PNG, JPEG or WebP.");
	const bytes = await readFile(path);
	const name = basename(path).replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 120) || "screenshot";
	return { name, mimeType, data: bytes.toString("base64") };
}
