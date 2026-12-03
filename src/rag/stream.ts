const MAX_EVENT_LENGTH = 1024 * 1024;

type ModelChunk = {
	choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>;
	response?: unknown;
	finish_reason?: unknown;
	error?: unknown;
};

async function* readSseEvents(reader: ReadableStreamDefaultReader<string>) {
	let pendingLine = "";
	let skipLineFeed = false;
	let event = "";
	let data: string[] = [];
	let dataLength = 0;

	while (true) {
		const { done, value } = await reader.read();
		if (done) return;
		if (!value) continue;

		// A CR at the end of the last chunk already terminated its line.
		const text = skipLineFeed && value.startsWith("\n") ? value.slice(1) : value;
		skipLineFeed = value.endsWith("\r");
		let offset = 0;
		for (const ending of text.matchAll(/\r\n|\r|\n/g)) {
			const line = pendingLine + text.slice(offset, ending.index);
			pendingLine = "";
			offset = ending.index + ending[0].length;
			if (line.length > MAX_EVENT_LENGTH) throw new Error("Workers AI SSE line is too large.");

			if (line === "") {
				if (data.length || event === "error") yield { event, data: data.join("\n") };
				event = "";
				data = [];
				dataLength = 0;
				continue;
			}

			const colon = line.indexOf(":");
			const field = colon === -1 ? line : line.slice(0, colon);
			const fieldValue = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
			if (field === "data") {
				dataLength += fieldValue.length + 1;
				if (dataLength > MAX_EVENT_LENGTH) throw new Error("Workers AI SSE event is too large.");
				data.push(fieldValue);
			} else if (field === "event") {
				event = fieldValue;
			}
		}

		pendingLine += text.slice(offset);
		if (pendingLine.length > MAX_EVENT_LENGTH) throw new Error("Workers AI SSE line is too large.");
	}
}

async function* readModelDeltas(reader: ReadableStreamDefaultReader<string>) {
	let finished = false;
	for await (const { event, data } of readSseEvents(reader)) {
		if (event === "error") throw new Error("Workers AI sent an error event.");
		const payload = data.trim();
		if (!payload) continue;
		if (payload === "[DONE]") return;

		const chunk: ModelChunk | null = JSON.parse(payload);
		const choice = chunk?.choices?.[0];
		const finishReason = choice?.finish_reason ?? chunk?.finish_reason;
		if (chunk?.error != null || finishReason === "error") {
			throw new Error("Workers AI reported a generation error.");
		}
		if (typeof finishReason === "string" && finishReason) finished = true;
		const delta = choice?.delta?.content ?? chunk?.response;
		if (typeof delta === "string" && delta.length) yield delta;
	}
	if (!finished) throw new Error("Workers AI stream ended before completion.");
}

export function createRagStream(
	sources: object[],
	startGeneration: () => Promise<ReadableStream>,
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	const encode = (event: "sources" | "text" | "done" | "error", data: object) =>
		encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	let reader: ReadableStreamDefaultReader<string> | undefined;
	let deltas: ReturnType<typeof readModelDeltas> | undefined;
	let canceled = false;

	async function cancelUpstream(reason?: unknown) {
		const activeReader = reader;
		reader = undefined;
		if (!activeReader) return;
		try {
			await activeReader.cancel(reason);
		} catch {
			// An errored upstream stream has already stopped.
		} finally {
			activeReader.releaseLock();
		}
	}

	return new ReadableStream({
		start(controller) {
			controller.enqueue(encode("sources", { sources }));
		},
		async pull(controller) {
			try {
				if (!deltas) {
					const upstream = await startGeneration();
					if (canceled) {
						await upstream.cancel();
						return;
					}
					reader = upstream.pipeThrough(new TextDecoderStream("utf-8", { fatal: true })).getReader();
					deltas = readModelDeltas(reader);
				}
				const next = await deltas.next();
				if (canceled) return;
				if (!next.done) {
					controller.enqueue(encode("text", { delta: next.value }));
					return;
				}
				controller.enqueue(encode("done", {}));
			} catch (error) {
				if (canceled) return;
				console.error("RAG generation stream failed", error);
				controller.enqueue(encode("error", { message: "Answer generation failed." }));
			}
			controller.close();
			await cancelUpstream();
		},
		async cancel(reason) {
			canceled = true;
			await cancelUpstream(reason);
		},
	});
}
