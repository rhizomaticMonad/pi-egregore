import { normalizePhone } from "./config.mjs";

/**
 * Thin Photon/Spectrum adapter. The gateway owns routing; this module owns the
 * long-lived iMessage conversation and turns provider messages into plain
 * `{ id, text, sender, space, message, replyToId }` records.
 */
export async function createPhoton({ config, onMessage, log = console, sdk } = {}) {
	let Spectrum = sdk?.Spectrum, imessage = sdk?.imessage, attachment = sdk?.attachment, textContent = sdk?.text;
	if (!sdk) {
		try {
			({ Spectrum, attachment, text: textContent } = await import("@spectrum-ts/core"));
			({ imessage } = await import("@spectrum-ts/imessage"));
		} catch (error) {
			throw new Error("Photon SDK is unavailable. Run `npm ci --omit=dev` in ops/text-me, then restart the gateway.", { cause: error });
		}
	}
	if (!Spectrum || !imessage || !attachment || !textContent) throw new Error("Photon SDK did not provide Spectrum/imessage/attachment/text.");
	const app = await Spectrum({
		projectId: config.projectId,
		projectSecret: config.projectSecret,
		providers: [imessage.config()],
		telemetry: false,
		options: { logLevel: "silent" },
	});
	const platform = imessage(app);
	const owner = await platform.user(config.phone);
	const dm = await platform.space.create(owner);
	let stopped = false;
	let loop;

	const send = async (text, { space, replyTo, attachments = [] } = {}) => {
		const target = space ?? dm;
		const content = attachments.length
			? [textContent(text), ...attachments.map(item => attachment(Buffer.from(item.data, "base64"), {
				name: item.name, mimeType: item.mimeType,
			}))]
			: text;
		const result = replyTo && typeof replyTo.reply === "function"
			? await (Array.isArray(content) ? replyTo.reply(...content) : replyTo.reply(content))
			: await (Array.isArray(content) ? target.send(...content) : target.send(content));
		const messages = (Array.isArray(result) ? result : [result]).filter(Boolean);
		const message = messages[0];
		return { id: message?.id, message, messages };
	};

	const start = () => {
		if (loop) return loop;
		loop = (async () => {
			try {
				for await (const [space, message] of app.messages) {
					if (stopped) break;
					if (message.direction !== "inbound") continue;
					const sender = normalizePhone(message.sender?.id ?? "");
					if (sender !== normalizePhone(config.phone)) continue;
					const content = message.content ?? {};
					let text = "";
					if (content.type === "text") text = content.text ?? "";
					else if (content.type === "reply") text = content.text ?? content.content?.text ?? "";
					else if (content.type === "group" && typeof content.text === "string") text = content.text;
					else {
						await send("Only text replies are supported by the Pi bridge.", { space, replyTo: message }).catch(() => {});
						continue;
					}
					if (!text.trim()) continue;
					try {
						await onMessage({
							id: message.id,
							text,
							sender,
							space,
							message,
							replyToId: content.target?.id ?? content.replyTo?.id ?? content.parentId ?? message.parentId,
						});
					} catch (error) {
						log.error?.("text-me inbound handler failed", error);
					}
				}
			} catch (error) {
				if (!stopped) {
					log.error?.("Photon message stream stopped", error);
					throw error;
				}
			}
		})();
		return loop;
	};

	const stop = async () => {
		stopped = true;
		await app.stop().catch(() => {});
		if (loop) await loop.catch(() => {});
	};

	return { start, send, stop, app, platform };
}
