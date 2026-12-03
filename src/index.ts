/**
 * Welcome to Cloudflare Workers! This is your first worker.
 *
 * - Run `npm run dev` in your terminal to start a development server
 * - Open a browser tab at http://localhost:8787/ to see your worker in action
 * - Run `npm run deploy` to publish your worker
 *
 * Bind resources to your worker in `wrangler.jsonc`. After adding bindings, a type definition for the
 * `Env` object can be regenerated with `npm run cf-typegen`.
 *
 * Learn more at https://developers.cloudflare.com/workers/
 */

import { retrieveKnowledge } from "./rag/retrieve";
import { retrieveSourceAwareKnowledge } from "./rag/source-aware";
import {
	generateGroundedAnswer,
	generateTestAnswer,
	streamGroundedAnswer,
} from "./rag/generate";
import { createRagStream } from "./rag/stream";

function summarizeSource({ id, score, metadata }: VectorizeMatch, index: number) {
	return {
		number: index + 1,
		id,
		score,
		sourceId: metadata?.sourceId,
		title: metadata?.title,
		section: metadata?.section,
	};
}

function sourceLink(value: VectorizeVectorMetadata | undefined): string | undefined {
	if (typeof value !== "string" || !URL.canParse(value)) return;
	const { protocol } = new URL(value);
	if (protocol === "http:" || protocol === "https:") return value;
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const { pathname } = url;

		if (request.method === "GET" && pathname === "/") {
			return new Response("Hello World!");
		}

		if (request.method === "GET" && pathname === "/health") {
			return Response.json({
				status: "ok",
				service: "portfolio-rag-assistant",
			});
		}

		const streamRag = request.method === "GET" && pathname === "/rag-stream-test";
		if (
			streamRag ||
			pathname === "/rag-test" ||
			(request.method === "GET" && pathname === "/rag-hybrid-test")
		) {
			const question = url.searchParams.get("q")?.trim();
			if (!question) {
				return Response.json(
					{ error: "Missing q query parameter." },
					{ status: 400 },
				);
			}

			const { chunks, mode: retrievalMode, retrievalMs, embeddingError, searches } =
				await retrieveSourceAwareKnowledge(env, question);
			if (
				embeddingError !== undefined ||
				searches.every(({ error }) => error !== undefined)
			) {
				return Response.json(
					{ error: "Hybrid retrieval failed.", retrievalMode, retrievalMs },
					{ status: 502 },
				);
			}

			if (streamRag) {
				const sources = chunks.map((chunk, index) => ({
					...summarizeSource(chunk, index),
					paperUrl: sourceLink(chunk.metadata?.paperUrl),
					repositoryUrl: sourceLink(chunk.metadata?.repositoryUrl),
					portfolioUrl: sourceLink(chunk.metadata?.portfolioUrl),
					liveDemoUrl: sourceLink(chunk.metadata?.liveDemoUrl),
				}));
				const stream = createRagStream(sources, () =>
					streamGroundedAnswer(env.AI, question, chunks),
				);
				return new Response(stream, {
					headers: {
						"Content-Type": "text/event-stream",
						"Cache-Control": "no-cache",
					},
				});
			}

			const generationStartedAt = performance.now();
			const answer = await generateGroundedAnswer(env.AI, question, chunks);
			const generationMs = performance.now() - generationStartedAt;

			return Response.json({
				question,
				answer,
				sources: chunks.map(summarizeSource),
				retrievalMode,
				retrievalMs,
				generationMs,
			});
		}

		if (url.pathname === "/generate-test") {
			const question = url.searchParams.get("q")?.trim();

			if (!question) {
				return Response.json(
					{ error: "Missing q query parameter." },
					{ status: 400 },
				);
			}

			const answer = await generateTestAnswer(
				env.AI,
				question,
			);

			return Response.json({
				question,
				answer,
			});
		}

		if (request.method === "GET" && pathname === "/retrieve-test") {
			const query = url.searchParams.get("q")?.trim();

			if (!query) {
				return Response.json(
					{ error: "Missing query parameter: q" },
					{ status: 400 },
				);
			}

			const matches = await retrieveKnowledge(env, query, 3);

			return Response.json({
				query,
				matches,
			});
		}

		if (
			request.method === "GET" &&
			pathname === "/retrieve-source-aware-test"
		) {
			const query = url.searchParams.get("q")?.trim();
			if (!query) {
				return Response.json(
					{ error: "Missing query parameter: q" },
					{ status: 400 },
				);
			}

			const retrieval = await retrieveSourceAwareKnowledge(env, query);
			const failed =
				retrieval.embeddingError !== undefined ||
				retrieval.searches.every(({ error }) => error !== undefined);
			return Response.json(retrieval, { status: failed ? 502 : 200 });
		}

		return Response.json({ error: "Not found" }, { status: 404 });
	},
} satisfies ExportedHandler<Env>;
