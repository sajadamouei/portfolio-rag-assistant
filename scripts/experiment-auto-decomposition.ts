import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const WORKER_URL = "http://127.0.0.1:8787";
const TOP_K = 3;
const RETRIEVAL_TIMEOUT_MS = 15_000;
const PLANNER_TIMEOUT_MS = 60_000;
const EVALUATION_PATH = "evaluation/retrieval-questions.json";
const RESULTS_PATH = "generated/auto-decomposition-results.json";

type EvidenceGroup = { sourceId: string; sections: string[] };
type EvaluationCase = {
	id: string;
	question: string;
	requiredEvidence: EvidenceGroup[];
};

type Chunk = {
	id: string;
	score: number;
	metadata?: { sourceId?: string; section?: string; title?: string; text?: string };
};

type Retrieval = { chunks: Chunk[]; error?: string };
type Subquery = Retrieval & { number: number; question: string };
type Source = { number: number; chunk: Chunk; ranks?: string[] };
type Coverage = {
	coveredGroups: number;
	requiredGroups: number;
	fullCoverage: boolean;
	missingGroups: EvidenceGroup[];
};

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function requestJson(endpoint: string, query: string, timeoutMs: number): Promise<unknown> {
	const url = new URL(endpoint, WORKER_URL);
	url.searchParams.set("q", query);
	const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
	if (!response.ok) {
		const detail = (await response.text()).trim().slice(0, 300);
		throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
	}
	return response.json();
}

async function retrieve(question: string): Promise<Retrieval> {
	try {
		const response = (await requestJson("/retrieve-test", question, RETRIEVAL_TIMEOUT_MS)) as {
			matches?: { matches?: Chunk[] };
		} | null;
		const chunks = response?.matches?.matches;
		if (
			!Array.isArray(chunks) ||
			chunks.some((chunk) => typeof chunk?.id !== "string" || !chunk.id || !Number.isFinite(chunk.score))
		) {
			throw new Error("Invalid retrieval response: expected ranked chunks with IDs and scores.");
		}
		return { chunks: chunks.slice(0, TOP_K) };
	} catch (error) {
		return { chunks: [], error: describeError(error) };
	}
}

function parseQuestions(answer: string): [string, string] {
	const lines = answer.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const first = lines[0]?.match(/^1[.)]\s+([^?？؟]+[?？؟])$/u)?.[1];
	const second = lines[1]?.match(/^2[.)]\s+([^?？؟]+[?？؟])$/u)?.[1];
	if (lines.length !== 2 || !first || !second) {
		throw new Error("Expected exactly two numbered questions, one per line.");
	}
	const normalize = (question: string) => question.slice(0, -1).trim().replace(/\s+/g, " ").toLowerCase();
	const normalizedFirst = normalize(first);
	const normalizedSecond = normalize(second);
	if (!normalizedFirst || !normalizedSecond || normalizedFirst === normalizedSecond) {
		throw new Error("Expected two nonempty, distinct questions.");
	}
	return [first, second];
}

async function plan(question: string) {
	const prompt = [
		"Decompose the original question below into exactly two focused retrieval questions.",
		"Preserve every distinct information need across the two questions. Group related needs if necessary.",
		"For multiple subjects, cover each relevant subject. For a comparison, seek comparable information about each subject.",
		"For multiple aspects of one subject, cover the distinct aspects and name the subject in each question.",
		"For a single information need, use complementary search formulations for that need.",
		"Make each question self-contained by naming its subject and keeping any necessary qualifiers.",
		"Use useful search terminology and faithful synonyms. Do not invent facts, assume answers, or add a focus on numerical metrics unless the original question calls for them.",
		"Use the language of the original question. Return only two questions, on separate lines beginning with '1. ' and '2. '. End each with a question mark.",
		"",
		"Original question",
		question,
	].join("\n");

	const startedAt = performance.now();
	let rawAnswer: string | null = null;
	try {
		const response = (await requestJson("/generate-test", prompt, PLANNER_TIMEOUT_MS)) as { answer?: unknown } | null;
		if (typeof response?.answer !== "string") {
			throw new Error("Invalid generation response: expected an answer string.");
		}
		rawAnswer = response.answer;
		const questions = parseQuestions(rawAnswer);
		return { questions, rawAnswer, latencyMs: Math.round(performance.now() - startedAt) };
	} catch (error) {
		return { questions: null, rawAnswer, latencyMs: Math.round(performance.now() - startedAt), error: describeError(error) };
	}
}

function interleave(subqueries: Subquery[]): Source[] {
	const byChunkId = new Map<string, { chunk: Chunk; ranks: string[] }>();
	for (let rank = 0; rank < TOP_K; rank++) {
		for (const { number, chunks } of subqueries) {
			const chunk = chunks[rank];
			if (!chunk) continue;

			const label = `Q${number} #${rank + 1}`;
			const existing = byChunkId.get(chunk.id);
			if (existing) {
				existing.ranks.push(label);
			} else {
				byChunkId.set(chunk.id, { chunk, ranks: [label] });
			}
		}
	}
	// Two top-three lists yield at most six unique sources.
	return [...byChunkId.values()].map((entry, index) => ({ ...entry, number: index + 1 }));
}

function evaluateCoverage(sources: Source[], requiredEvidence: EvidenceGroup[]): Coverage {
	const missingGroups = requiredEvidence.filter(({ sourceId, sections }) =>
		!sources.some(({ chunk: { metadata } }) =>
			metadata?.sourceId === sourceId &&
			metadata.section !== undefined &&
			sections.includes(metadata.section),
		),
	);
	return {
		coveredGroups: requiredEvidence.length - missingGroups.length,
		requiredGroups: requiredEvidence.length,
		fullCoverage: missingGroups.length === 0,
		missingGroups,
	};
}

async function evaluateCase(item: EvaluationCase) {
	const startedAt = performance.now();
	const baselineRetrieval = await retrieve(item.question);
	const baselineSources = baselineRetrieval.chunks.map((chunk, index) => ({ number: index + 1, chunk }));
	const planner = await plan(item.question);
	const subqueries: Subquery[] = [];
	for (const [index, question] of (planner.questions ?? []).entries()) {
		subqueries.push({ number: index + 1, question, ...await retrieve(question) });
	}
	const combinedSources = interleave(subqueries);
	return {
		id: item.id,
		question: item.question,
		requiredEvidence: item.requiredEvidence,
		planner,
		subqueries,
		baseline: {
			sources: baselineSources,
			coverage: evaluateCoverage(baselineSources, item.requiredEvidence),
			error: baselineRetrieval.error,
		},
		combined: {
			sources: combinedSources,
			coverage: evaluateCoverage(combinedSources, item.requiredEvidence),
		},
		elapsedMs: Math.round(performance.now() - startedAt),
	};
}

function printEvidence(label: string, { sources, coverage }: { sources: Source[]; coverage: Coverage }) {
	console.log(`  ${label} (${sources.length} chunks)`);
	for (const { number, chunk, ranks } of sources) {
		const { sourceId = "unknown source", section = "unknown section" } = chunk.metadata ?? {};
		const provenance = ranks ? ` | ${ranks.join(", ")}` : "";
		console.log(`    [Source ${number}] ${sourceId} / ${section} (${chunk.id}) | score ${chunk.score}${provenance}`);
	}
	console.log(`    Evidence coverage: ${coverage.coveredGroups}/${coverage.requiredGroups} | Full coverage: ${coverage.fullCoverage ? "yes" : "no"}`);
	console.log(`    Missing evidence groups: ${coverage.missingGroups.length || "none"}`);
	for (const { sourceId, sections } of coverage.missingGroups) {
		console.log(`      - ${sourceId} / ${sections.join(" OR ")}`);
	}
}

type CaseResult = Awaited<ReturnType<typeof evaluateCase>>;

function printCase(result: CaseResult) {
	console.log(`\n${result.id} | ${result.question}`);
	console.log("  Generated subqueries");
	if (result.planner.error !== undefined) console.log(`    Planning failed: ${result.planner.error}`);
	for (const { number, question, error } of result.subqueries) {
		console.log(`    ${number}. ${question}`);
		if (error !== undefined) console.log(`       Retrieval failed: ${error}`);
	}
	if (result.baseline.error !== undefined) console.log(`  Baseline retrieval failed: ${result.baseline.error}`);
	printEvidence("Baseline retrieved evidence", result.baseline);
	printEvidence("Combined retrieved evidence", result.combined);
	console.log(`  Planner latency: ${result.planner.latencyMs} ms | Total elapsed: ${result.elapsedMs} ms`);
}

function summarize(coverages: Coverage[]) {
	const coveredGroups = coverages.reduce((total, coverage) => total + coverage.coveredGroups, 0);
	const requiredGroups = coverages.reduce((total, coverage) => total + coverage.requiredGroups, 0);
	const fullCoverageCases = coverages.filter(({ fullCoverage }) => fullCoverage).length;
	return {
		coveredGroups,
		requiredGroups,
		evidenceCoverage: coveredGroups / requiredGroups,
		fullCoverageCases,
		totalCases: coverages.length,
		fullCoverage: fullCoverageCases / coverages.length,
	};
}

function printSummary(label: string, summary: ReturnType<typeof summarize>) {
	const evidencePercent = (summary.evidenceCoverage * 100).toFixed(1);
	const fullPercent = (summary.fullCoverage * 100).toFixed(1);
	console.log(`${label} evidence coverage: ${summary.coveredGroups}/${summary.requiredGroups} (${evidencePercent}%)`);
	console.log(`${label} full coverage: ${summary.fullCoverageCases}/${summary.totalCases} (${fullPercent}%)`);
}

async function main() {
	const cases = (JSON.parse(await readFile(EVALUATION_PATH, "utf8")) as EvaluationCase[])
		.filter(({ id }) => /^ret-03[1-6]$/.test(id));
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

	const summary = {
		baseline: summarize(results.map(({ baseline }) => baseline.coverage)),
		automaticDecomposition: summarize(results.map(({ combined }) => combined.coverage)),
		planningFailures: results.filter(({ planner }) => planner.questions === null).length,
		baselineRetrievalFailures: results.filter(({ baseline }) => baseline.error !== undefined).length,
		subqueryRetrievalFailures: results.flatMap(({ subqueries }) => subqueries).filter(({ error }) => error !== undefined).length,
	};
	console.log("\nAutomatic decomposition summary");
	printSummary("Baseline", summary.baseline);
	printSummary("Automatic decomposition", summary.automaticDecomposition);
	console.log(`Planning failures: ${summary.planningFailures}/${cases.length}`);
	console.log(`Retrieval failures: ${summary.baselineRetrievalFailures} baseline, ${summary.subqueryRetrievalFailures} subquery`);

	await mkdir(path.dirname(RESULTS_PATH), { recursive: true });
	await writeFile(RESULTS_PATH, `${JSON.stringify({ summary, results }, null, 2)}\n`, "utf8");
	console.log(`\nSaved ${RESULTS_PATH}`);
}

main().catch((error) => {
	console.error(describeError(error));
	process.exitCode = 1;
});
