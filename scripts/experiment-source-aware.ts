import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SourceAwareRetrieval } from "../src/rag/source-aware";

const RETRIEVAL_URL = "http://127.0.0.1:8787/retrieve-source-aware-test";
const RETRIEVAL_TIMEOUT_MS = 15_000;
const EVALUATION_PATH = "evaluation/retrieval-questions.json";
const RESULTS_PATH = "generated/source-aware-hybrid-results.json";

type EvidenceGroup = { sourceId: string; sections: string[] };
type EvaluationCase = {
	id: string;
	question: string;
	requiredEvidence: EvidenceGroup[];
};

async function retrieve(question: string): Promise<SourceAwareRetrieval> {
	const url = new URL(RETRIEVAL_URL);
	url.searchParams.set("q", question);
	const response = await fetch(url, { signal: AbortSignal.timeout(RETRIEVAL_TIMEOUT_MS) });
	if (!response.ok && response.status !== 502) {
		const detail = (await response.text()).trim().slice(0, 300);
		throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
	}

	// The route also returns diagnostics when all binding calls fail (HTTP 502).
	const retrieval = (await response.json().catch(() => null)) as SourceAwareRetrieval | null;
	if (
		retrieval?.query !== question ||
		(retrieval.mode !== "source-aware" && retrieval.mode !== "single-query") ||
		!Array.isArray(retrieval.detectedSources) ||
		!Array.isArray(retrieval.searches) ||
		!Array.isArray(retrieval.chunks) ||
		retrieval.chunks.some((chunk) => typeof chunk?.id !== "string" || !Number.isFinite(chunk.score)) ||
		!Number.isFinite(retrieval.retrievalMs)
	) {
		throw new Error(`Invalid source-aware retrieval response (HTTP ${response.status}).`);
	}
	return retrieval;
}

async function evaluateCase({ id, question, requiredEvidence }: EvaluationCase) {
	const startedAt = performance.now();
	let retrieval: SourceAwareRetrieval | null = null;
	let requestError: string | undefined;
	try {
		retrieval = await retrieve(question);
	} catch (error) {
		requestError = error instanceof Error ? error.message : String(error);
	}
	const requestMs = performance.now() - startedAt;
	const chunks = retrieval?.chunks ?? [];
	const missingGroups = requiredEvidence.filter(({ sourceId, sections }) =>
		!chunks.some(({ metadata }) =>
			metadata?.sourceId === sourceId &&
			typeof metadata.section === "string" &&
			sections.includes(metadata.section),
		),
	);
	const requiredGroups = requiredEvidence.length;
	const coveredGroups = requiredGroups - missingGroups.length;
	return {
		id,
		question,
		requiredEvidence,
		retrieval,
		requestMs,
		requestError,
		coverage: {
			coveredGroups,
			requiredGroups,
			evidenceCoverage: coveredGroups / requiredGroups,
			fullCoverage: missingGroups.length === 0,
			missingGroups,
		},
	};
}

type CaseResult = Awaited<ReturnType<typeof evaluateCase>>;

function printCase({ id, question, retrieval, coverage, requestMs, requestError }: CaseResult) {
	console.log(`\n${id} | ${question}`);
	if (retrieval) {
		const { mode, detectedSources, searches, chunks, embeddingError, retrievalMs } = retrieval;
		const strategy = mode === "source-aware" ? "source-aware (filtered and balanced)" : "single-query (unfiltered)";
		console.log(`  Retrieval strategy: ${strategy} | Detected sources: ${detectedSources.map(({ sourceId }) => sourceId).join(", ") || "none"}`);
		if (embeddingError !== undefined) console.log(`  Embedding error: ${embeddingError}`);
		for (const { filter, topK, candidateIds, error } of searches) {
			console.log(`  Filter: ${filter ? JSON.stringify(filter) : "none"} | topK: ${topK} | Candidates: ${candidateIds.length}`);
			if (error !== undefined) console.log(`    Vectorize error: ${error}`);
		}
		console.log(`  Retrieved chunks: ${chunks.length}`);
		for (const [index, { id, score, metadata }] of chunks.entries()) {
			console.log(`    ${index + 1}. ${metadata?.sourceId ?? "unknown source"} / ${metadata?.section ?? "unknown section"} (${id}) | Score: ${score}`);
		}
		console.log(`  Worker retrieval: ${retrievalMs.toFixed(1)} ms`);
	}
	if (requestError !== undefined) console.log(`  Request error: ${requestError}`);
	console.log(`  Request duration: ${requestMs.toFixed(1)} ms`);
	console.log(`  Evidence coverage: ${coverage.coveredGroups}/${coverage.requiredGroups} | Full coverage: ${coverage.fullCoverage ? "yes" : "no"}`);
	console.log(`  Missing evidence groups: ${coverage.missingGroups.length || "none"}`);
	for (const { sourceId, sections } of coverage.missingGroups) {
		console.log(`    - ${sourceId} / ${sections.join(" OR ")}`);
	}
}

function summarize(results: CaseResult[]) {
	const coveredGroups = results.reduce((total, { coverage }) => total + coverage.coveredGroups, 0);
	const requiredGroups = results.reduce((total, { coverage }) => total + coverage.requiredGroups, 0);
	const fullCoverageCases = results.filter(({ coverage }) => coverage.fullCoverage).length;
	const errorCases = results.filter(({ requestError, retrieval }) =>
		requestError !== undefined ||
		retrieval?.embeddingError !== undefined ||
		retrieval?.searches.some(({ error }) => error !== undefined),
	).length;
	return {
		totalCases: results.length,
		coveredGroups,
		requiredGroups,
		evidenceCoverage: coveredGroups / requiredGroups,
		fullCoverageCases,
		fullCoverage: fullCoverageCases / results.length,
		errorCases,
	};
}

async function main() {
	const questions = JSON.parse(await readFile(EVALUATION_PATH, "utf8")) as EvaluationCase[];
	const cases = questions.filter(({ id }) => /^ret-03[1-6]$/.test(id));
	if (
		cases.length !== 6 ||
		new Set(cases.map(({ id }) => id)).size !== 6 ||
		cases.some(({ requiredEvidence }) => !requiredEvidence?.length)
	) {
		throw new Error("Expected all six cases ret-031 through ret-036 with required evidence.");
	}

	const results: CaseResult[] = [];
	for (const item of cases) {
		const result = await evaluateCase(item);
		results.push(result);
		printCase(result);
	}

	const summary = summarize(results);
	console.log(`\nEvidence coverage: ${summary.coveredGroups}/${summary.requiredGroups} (${(summary.evidenceCoverage * 100).toFixed(1)}%)`);
	console.log(`Full coverage: ${summary.fullCoverageCases}/${summary.totalCases} (${(summary.fullCoverage * 100).toFixed(1)}%)`);
	console.log(`Cases with errors: ${summary.errorCases}/${summary.totalCases}`);

	await mkdir(path.dirname(RESULTS_PATH), { recursive: true });
	await writeFile(RESULTS_PATH, `${JSON.stringify({ summary, results }, null, 2)}\n`, "utf8");
	console.log(`\nSaved ${RESULTS_PATH}`);
	if (summary.errorCases > 0) process.exitCode = 1;
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
