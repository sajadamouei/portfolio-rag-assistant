import {
	env,
	createExecutionContext,
	waitOnExecutionContext,
	SELF,
} from "cloudflare:test";
import { describe, it, expect, vi } from "vitest";
import worker from "../src/index";

// For now, you'll need to do something like this to get a correctly-typed
// `Request` to pass to `worker.fetch()`.
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const propertyOps = "propertyops-ai-investigator";
const vector = [0.1, 0.2];

function mockEnv(run: Env["AI"]["run"], query: Env["VECTORIZE"]["query"]): Env {
	return { AI: { run }, VECTORIZE: { query } } as Env;
}

const makeMatches = (sourceId: string) => Array.from({ length: 6 }, (_, index) => ({
	id: `${sourceId}-${index + 1}`,
	score: 1 - index / 10,
	metadata: {
		sourceId,
		title: sourceId,
		section: `Section ${index + 1}`,
		text: `Evidence ${index + 1} for ${sourceId}`,
	},
}));

describe("portfolio RAG assistant worker", () => {
	it("returns Hello World! from GET /", async () => {
		const request = new IncomingRequest("http://example.com");
		// Create an empty context to pass to `worker.fetch()`.
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);
		// Wait for all `Promise`s passed to `ctx.waitUntil()` to settle before running test assertions
		await waitOnExecutionContext(ctx);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("Hello World!");
	});

	it("returns service health from GET /health", async () => {
		const response = await SELF.fetch("https://example.com/health");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			status: "ok",
			service: "portfolio-rag-assistant",
		});
	});

	it("returns 404 for an unknown route", async () => {
		const response = await SELF.fetch("https://example.com/unknown");

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "Not found" });
	});

	it("recognizes PropertyOps by its document title in single-query mode", async () => {
		const title = "PropertyOps AI Investigator - Agentic HVAC Investigation Demo";
		const run = vi.fn().mockResolvedValueOnce({ data: [vector] });
		const query = vi.fn().mockResolvedValueOnce({ matches: [], count: 0 });
		const request = new IncomingRequest(`https://example.com/retrieve-source-aware-test?q=${encodeURIComponent(title)}`);
		const response = await worker.fetch(request, mockEnv(run, query), createExecutionContext());

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			mode: "single-query",
			detectedSources: [{ sourceId: propertyOps, title }],
		});
		expect(query.mock.calls).toEqual([[vector, { topK: 6, returnMetadata: "all" }]]);
	});
});

describe.each(["/rag-test", "/rag-hybrid-test"])("GET %s", (pathname) => {
	const course = "ai-course-builder";
	const dryEye = "dry-eye-classification";
	const courseMatches = makeMatches(course);
	const dryEyeMatches = makeMatches(dryEye);
	const propertyOpsMatches = makeMatches(propertyOps);
	const matchesBySource = new Map([
		[course, courseMatches],
		[dryEye, dryEyeMatches],
		[propertyOps, propertyOpsMatches],
	]);

	const filteredQueryOptions = (...sourceIds: string[]) => sourceIds.map((sourceId) => ({
		topK: 6, returnMetadata: "all", filter: { sourceId },
	}));

	it.each([
		{
			mode: "single-query",
			question: "What has Sajad built?",
			queryOptions: [{ topK: 6, returnMetadata: "all" }],
			expectedMatches: courseMatches,
		},
		{
			mode: "single-query",
			question: "How does AgoCourse work?",
			queryOptions: [{ topK: 6, returnMetadata: "all" }],
			expectedMatches: courseMatches,
		},
		{
			mode: "single-query",
			question: "How does PropertyOps investigate HVAC faults?",
			queryOptions: [{ topK: 6, returnMetadata: "all" }],
			expectedMatches: propertyOpsMatches,
		},
		{
			mode: "source-aware",
			question: "Compare AgoCourse and the dry eye research.",
			queryOptions: filteredQueryOptions(course, dryEye),
			expectedMatches: courseMatches.slice(0, 3).flatMap((match, index) => [match, dryEyeMatches[index]]),
		},
		{
			mode: "source-aware",
			question: "Compare PropertyOps AI and AgoCourse.",
			queryOptions: filteredQueryOptions(course, propertyOps),
			expectedMatches: courseMatches.slice(0, 3).flatMap((match, index) => [match, propertyOpsMatches[index]]),
		},
		{
			mode: "source-aware",
			question: "Compare PropertyOps Investigator and the dry eye classification project.",
			queryOptions: filteredQueryOptions(dryEye, propertyOps),
			expectedMatches: dryEyeMatches.slice(0, 3).flatMap((match, index) => [match, propertyOpsMatches[index]]),
		},
	])("returns numbered evidence in generation order for $mode ($question)", async ({ mode, question, queryOptions, expectedMatches }) => {
		const answer = "A grounded comparison [Source 1] [Source 6].";
		const run = vi.fn()
			.mockResolvedValueOnce({ data: [vector] })
			.mockResolvedValueOnce({ choices: [{ message: { content: answer } }] });
		const query = vi.fn<Env["VECTORIZE"]["query"]>(async (_values, options) => {
			const sourceId = options?.filter?.sourceId;
			const matches = typeof sourceId === "string" ? (matchesBySource.get(sourceId) ?? []) : expectedMatches;
			return { matches, count: matches.length };
		});
		const request = new IncomingRequest(`https://example.com${pathname}?q=${encodeURIComponent(` ${question} `)}`);
		const response = await worker.fetch(request, mockEnv(run, query), createExecutionContext());

		expect(query.mock.calls).toEqual(queryOptions.map((options) => [vector, options]));
		expect(run).toHaveBeenCalledTimes(2);
		expect(run).toHaveBeenNthCalledWith(1, "@cf/baai/bge-m3", { text: [question] });
		const context = expectedMatches.map(({ metadata }, index) =>
			`[Source ${index + 1}]\nTitle: ${metadata.title}\nSection: ${metadata.section}\nContent: ${metadata.text}`,
		).join("\n\n");
		expect(run).toHaveBeenNthCalledWith(2, "@cf/google/gemma-4-26b-a4b-it", {
			messages: [
				expect.objectContaining({ role: "system" }),
				{ role: "user", content: `Portfolio context:\n${context}\n\nQuestion: ${question}` },
			],
			chat_template_kwargs: {
				enable_thinking: false,
			},
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toContain("application/json");
		expect(await response.json()).toEqual({
			question,
			answer,
			sources: expectedMatches.map(({ id, score, metadata: { sourceId, title, section } }, index) => ({
				number: index + 1, id, score, sourceId, title, section,
			})),
			retrievalMode: mode,
			retrievalMs: expect.any(Number),
			generationMs: expect.any(Number),
		});
	});
});

describe("/rag-stream-test", () => {
	it("streams numbered sources, incremental text, and completion with the same grounded input", async () => {
		const course = "ai-course-builder";
		const dryEye = "dry-eye-classification";
		const question = "Compare AgoCourse and the dry eye research.";
		const courseLinks = {
			repositoryUrl: "https://example.com/repo",
			portfolioUrl: "https://example.com/portfolio",
			liveDemoUrl: "https://example.com/demo",
		};
		const researchLinks = { paperUrl: "https://example.com/paper" };
		const matchesBySource = new Map<string, VectorizeMatch[]>([
			[course, makeMatches(course).map((match) => ({
				...match, metadata: { ...match.metadata, ...courseLinks },
			}))],
			[dryEye, makeMatches(dryEye).map((match) => ({
				...match, metadata: { ...match.metadata, ...researchLinks, liveDemoUrl: "javascript:alert(1)" },
			}))],
		]);
		const query = vi.fn<Env["VECTORIZE"]["query"]>(async (_values, options) => {
			const matches = matchesBySource.get(String(options?.filter?.sourceId)) ?? [];
			return { matches, count: matches.length };
		});
		const { promise: controller, resolve } = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
		const { promise: upstream, resolve: startUpstream } = Promise.withResolvers<ReadableStream<Uint8Array>>();
		const run = vi.fn()
			.mockResolvedValueOnce({ data: [vector] })
			.mockResolvedValueOnce({ choices: [{ message: { content: "A grounded answer." } }] })
			.mockResolvedValueOnce({ data: [vector] })
			.mockImplementationOnce(() => upstream);
		const bindings = mockEnv(run, query);
		const queryString = `q=${encodeURIComponent(` ${question} `)}`;
		const jsonRequest = new IncomingRequest(`https://example.com/rag-hybrid-test?${queryString}`);
		const jsonResponse = await worker.fetch(jsonRequest, bindings, createExecutionContext());
		expect(jsonResponse.status).toBe(200);
		const { sources } = await jsonResponse.json<{ sources: Array<{ number: number; sourceId: string }> }>();
		expect(sources).toHaveLength(6);
		const request = new IncomingRequest(`https://example.com/rag-stream-test?${queryString}`);
		const response = await worker.fetch(request, bindings, createExecutionContext());
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("text/event-stream");
		expect(response.headers.get("Cache-Control")).toBe("no-cache");

		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		const readEvent = async () => decoder.decode((await reader.read()).value);
		const expectedSources = sources.map((source) => ({
			...source, ...(source.sourceId === course ? courseLinks : researchLinks),
		}));
		expect(await readEvent()).toBe(`event: sources\ndata: ${JSON.stringify({ sources: expectedSources })}\n\n`);

		const stream = new ReadableStream<Uint8Array>({ start: resolve });
		startUpstream(stream);
		const input = await controller;
		const encoder = new TextEncoder();
		const push = (chunk: string) => input.enqueue(encoder.encode(chunk));
		push('\uFEFF: heartbeat\r\n\r\ndata: {"choices":[],"usage":{"completion_tokens":1}}\n\n');
		push('data: {"choices":[{"delta":{"content":""}}]}\n\nda');
		push('ta: {"choices":\r\ndata: [{"delta":{"content":"Gr');
		const character = encoder.encode("ø");
		input.enqueue(character.slice(0, 1));
		input.enqueue(character.slice(1));
		push('nn [Source 1]"}}]}\r');
		push("\n\r\n");
		expect(await readEvent()).toBe('event: text\ndata: {"delta":"Grønn [Source 1]"}\n\n');

		push('data: {"choices":[{"delta":{"content":" "}}]}\n\ndata: {"response":"and [Source 2]."}\r\rdata: [DO');
		expect(await readEvent()).toBe('event: text\ndata: {"delta":" "}\n\n');
		expect(await readEvent()).toBe('event: text\ndata: {"delta":"and [Source 2]."}\n\n');
		push("NE]\n\n");
		expect(await readEvent()).toBe("event: done\ndata: {}\n\n");
		expect((await reader.read()).done).toBe(true);

		const expectedQueries = [course, dryEye].map((sourceId) => [
			vector, { topK: 6, returnMetadata: "all", filter: { sourceId } },
		]);
		expect(query.mock.calls).toEqual([...expectedQueries, ...expectedQueries]);
		expect(run).toHaveBeenCalledTimes(4);
		expect(run).toHaveBeenNthCalledWith(3, "@cf/baai/bge-m3", { text: [question] });
		expect(run).toHaveBeenNthCalledWith(4, "@cf/google/gemma-4-26b-a4b-it", {
			...run.mock.calls[1][1],
			stream: true,
			chat_template_kwargs: { enable_thinking: false },
		});
	});

	const sourcesEvent = 'event: sources\ndata: {"sources":[]}\n\n';
	const errorEvent = 'event: error\ndata: {"message":"Answer generation failed."}\n\n';
	const textEvent = 'event: text\ndata: {"delta":"Partial answer"}\n\n';
	const partialAnswer = 'data: {"choices":[{"delta":{"content":"Partial answer"}}]}\n\n';

	function fetchWithGeneration(generate: () => Promise<ReadableStream>) {
		const run = vi.fn().mockResolvedValueOnce({ data: [vector] }).mockImplementationOnce(generate);
		const query = vi.fn().mockResolvedValueOnce({ matches: [], count: 0 });
		const request = new IncomingRequest("https://example.com/rag-stream-test?q=AgoCourse");
		return worker.fetch(request, mockEnv(run, query), createExecutionContext());
	}

	it("sends an SSE error when inference rejects", async () => {
		const response = await fetchWithGeneration(async () => { throw new Error("Workers AI unavailable"); });
		expect(response.status).toBe(200);
		expect(await response.text()).toBe(sourcesEvent + errorEvent);
	});

	it.each([
		["a named error event", "event: error\ndata: temporarily unavailable\n\n"],
		["a JSON error payload", 'data: {"error":{"message":"Temporarily unavailable"}}\n\n'],
		["a malformed JSON event", "data: {broken JSON}\n\n"],
		["a truncated stream", "data: [DO"],
		["an oversized line", `data: ${"a".repeat(1024 * 1024)}`],
	])("sends an SSE error after partial text for %s", async (_label, tail) => {
		const response = await fetchWithGeneration(async () => new Response(partialAnswer + tail).body!);
		expect(await response.text()).toBe(sourcesEvent + textEvent + errorEvent);
	});

	it("ends with done if EOF follows a finish reason", async () => {
		const tail = 'data: {"choices":[{"finish_reason":"stop"}]}\n\n';
		const response = await fetchWithGeneration(async () => new Response(partialAnswer + tail).body!);
		expect(await response.text()).toBe(sourcesEvent + textEvent + "event: done\ndata: {}\n\n");
	});

	it("sends an SSE error when the upstream body fails", async () => {
		const { promise: controller, resolve } = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
		const stream = new ReadableStream<Uint8Array>({ start: resolve });
		const response = await fetchWithGeneration(async () => stream);
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		expect(decoder.decode((await reader.read()).value)).toBe(sourcesEvent);
		const input = await controller;
		input.enqueue(new TextEncoder().encode(partialAnswer));
		expect(decoder.decode((await reader.read()).value)).toBe(textEvent);
		input.error(new Error("Upstream connection lost"));
		expect(decoder.decode((await reader.read()).value)).toBe(errorEvent);
		expect((await reader.read()).done).toBe(true);
	});

	it("cancels the upstream body when the client disconnects", async () => {
		const { promise: canceled, resolve: cancel } = Promise.withResolvers<unknown>();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new TextEncoder().encode(partialAnswer)); },
			cancel,
		});
		const response = await fetchWithGeneration(async () => stream);
		const reader = response.body!.getReader();
		await reader.read();
		await reader.read();
		await reader.cancel("disconnected");
		expect(await canceled).toBe("disconnected");
	});

	it("only accepts GET", async () => {
		const response = await SELF.fetch("https://example.com/rag-stream-test?q=AgoCourse", { method: "POST" });
		expect(response.status).toBe(404);
	});

	it("returns 502 when embedding fails before streaming", async () => {
		const run = vi.fn().mockRejectedValueOnce(new Error("Embedding unavailable"));
		const query = vi.fn();
		const request = new IncomingRequest("https://example.com/rag-stream-test?q=AgoCourse");
		const response = await worker.fetch(request, mockEnv(run, query), createExecutionContext());

		expect(response.status).toBe(502);
		expect(response.headers.get("Content-Type")).toContain("application/json");
		expect(await response.json()).toEqual({
			error: "Hybrid retrieval failed.",
			retrievalMode: "single-query",
			retrievalMs: expect.any(Number),
		});
		expect(run).toHaveBeenCalledOnce();
		expect(query).not.toHaveBeenCalled();
	});
});

describe.each(["/rag-test", "/rag-hybrid-test", "/rag-stream-test"])("GET %s validation and errors", (pathname) => {
	it.each(["", "?q=%20"])("rejects a missing or blank question (%s)", async (queryString) => {
		const run = vi.fn();
		const query = vi.fn();
		const request = new IncomingRequest(`https://example.com${pathname}${queryString}`);
		const response = await worker.fetch(request, mockEnv(run, query), createExecutionContext());
		expect(response.status).toBe(400);
		expect(response.headers.get("Content-Type")).toContain("application/json");
		expect(await response.json()).toEqual({ error: "Missing q query parameter." });
		expect(run).not.toHaveBeenCalled();
		expect(query).not.toHaveBeenCalled();
	});

	it("returns 502 before generation when retrieval fails", async () => {
		const run = vi.fn().mockResolvedValueOnce({ data: [vector] });
		const query = vi.fn().mockRejectedValueOnce(new Error("Vectorize unavailable"));
		const request = new IncomingRequest(`https://example.com${pathname}?q=AgoCourse`);
		const response = await worker.fetch(request, mockEnv(run, query), createExecutionContext());

		expect(response.status).toBe(502);
		expect(response.headers.get("Content-Type")).toContain("application/json");
		expect(await response.json()).toEqual({
			error: "Hybrid retrieval failed.",
			retrievalMode: "single-query",
			retrievalMs: expect.any(Number),
		});
		expect(query).toHaveBeenCalledOnce();
		expect(run).toHaveBeenCalledOnce();
	});
});
