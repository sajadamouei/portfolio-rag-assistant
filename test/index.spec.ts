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
		expect(run).toHaveBeenNthCalledWith(2, "@cf/zai-org/glm-4.7-flash", {
			messages: [
				expect.objectContaining({ role: "system" }),
				{ role: "user", content: `Portfolio context:\n${context}\n\nQuestion: ${question}` },
			],
		});
		expect(response.status).toBe(200);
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

	it("rejects a blank question", async () => {
		const run = vi.fn();
		const query = vi.fn();
		const request = new IncomingRequest(`https://example.com${pathname}?q=%20`);
		const response = await worker.fetch(request, mockEnv(run, query), createExecutionContext());
		expect(response.status).toBe(400);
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
		expect(await response.json()).toEqual({
			error: "Hybrid retrieval failed.",
			retrievalMode: "single-query",
			retrievalMs: expect.any(Number),
		});
		expect(query).toHaveBeenCalledOnce();
		expect(run).toHaveBeenCalledOnce();
	});
});
