import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const evaluationPath = path.resolve("evaluation/generation-cases.json");
const outputPath = path.resolve("generated/generation-eval-results.json");
const RAG_URL = "http://127.0.0.1:8787/rag-test";

const nonBlankString = z.string().refine(
	(value) => value.trim().length > 0,
	"Expected non-blank text",
);
const requiredEvidenceSchema = z.object({
	sourceId: nonBlankString,
	sections: z.array(nonBlankString).min(1),
});
const generationCaseSchema = z.object({
	id: nonBlankString,
	question: nonBlankString,
	answerable: z.boolean(),
	expectedFacts: z.array(nonBlankString),
	requiredEvidence: z.array(requiredEvidenceSchema),
});
const generationCasesSchema = z.array(generationCaseSchema)
	.min(1)
	.refine(
		(cases) => new Set(cases.map(({ id }) => id)).size === cases.length,
		"Case IDs must be unique",
	);

const sourceSchema = z.looseObject({
	number: z.number().int().positive(),
	sourceId: z.string().optional(),
	section: z.string().optional(),
});
const ragResponseSchema = z.object({
	answer: nonBlankString,
	sources: z.array(sourceSchema),
});

type GenerationCase = z.infer<typeof generationCaseSchema>;
type RagResponse = z.infer<typeof ragResponseSchema>;
type Source = z.infer<typeof sourceSchema>;

async function requestAnswer(question: string) {
	const start = performance.now();
	let httpStatus: number | null = null;
	let response: RagResponse | null = null;
	let error: { message: string; body?: string } | null = null;

	try {
		const result = await fetch(`${RAG_URL}?q=${encodeURIComponent(question)}`, {
			redirect: "manual",
			signal: AbortSignal.timeout(60_000),
		});
		httpStatus = result.status;
		if (result.ok) {
			response = ragResponseSchema.parse(await result.json());
		} else {
			error = {
				message: `HTTP ${result.status} ${result.statusText}`.trim(),
				body: await result.text(),
			};
		}
	} catch (cause) {
		error = { message: cause instanceof Error ? cause.message : String(cause) };
	}

	return { httpStatus, durationMs: Math.round(performance.now() - start), response, error };
}

function evidenceCoverage(
	groups: GenerationCase["requiredEvidence"],
	sources: Source[],
) {
	const missingGroups = groups.filter(({ sourceId, sections }) =>
		!sources.some((source) =>
			source.sourceId === sourceId &&
			source.section !== undefined &&
			sections.includes(source.section),
		),
	);
	return {
		coveredGroups: groups.length - missingGroups.length,
		fullCoverage: missingGroups.length === 0,
		missingGroups,
	};
}

function checkAnswer(item: GenerationCase, { answer, sources }: RagResponse) {
	const citations = Array.from(
		answer.matchAll(/\[Source\s+(\d+)\]/gi),
		([label, digits]) => ({ label, sourceNumber: Number(digits) }),
	);
	const citedNumbers = new Set(citations.map(({ sourceNumber }) => sourceNumber));
	const returnedNumbers = new Set(sources.map(({ number }) => number));
	const citedSources = sources.filter(({ number }) => citedNumbers.has(number));
	const citationLabels = [...new Set(citations.map(({ label }) => label))];
	const invalidCitationLabels = [...new Set(citations
		.filter(({ sourceNumber }) => !returnedNumbers.has(sourceNumber))
		.map(({ label }) => label))];

	return {
		citationLabels,
		invalidCitationLabels,
		allCitationNumbersValid: citationLabels.length > 0
			? invalidCitationLabels.length === 0
			: null,
		unanswerableWithCitations: !item.answerable && citationLabels.length > 0,
		evidence: item.requiredEvidence.length > 0 ? {
			requiredGroups: item.requiredEvidence.length,
			retrieved: evidenceCoverage(item.requiredEvidence, sources),
			cited: evidenceCoverage(item.requiredEvidence, citedSources),
		} : null,
	};
}

async function evaluateCase(item: GenerationCase) {
	const { response, ...request } = await requestAnswer(item.question);
	return {
		...item,
		...request,
		answer: response?.answer ?? null,
		sources: response?.sources ?? null,
		checks: response ? checkAnswer(item, response) : null,
		manualReview: {
			expectedFactCorrectness: "not_reviewed",
			faithfulness: "not_reviewed",
			genuineCitationSupport: "not_reviewed",
			abstentionQuality: "not_reviewed",
		},
	};
}

async function main() {
	const raw = await readFile(evaluationPath, "utf8");
	const cases = generationCasesSchema.parse(JSON.parse(raw));
	const results: Awaited<ReturnType<typeof evaluateCase>>[] = [];

	for (const item of cases) {
		const result = await evaluateCase(item);
		results.push(result);
		console.log(`\n${item.id}: ${item.question} (${result.durationMs} ms)`);
		const { checks, error } = result;
		if (!checks) {
			const message = error?.message.replace(/\s+/g, " ").slice(0, 200);
			console.log(`  Request or response error: ${message}`);
			continue;
		}

		const { evidence, citationLabels, invalidCitationLabels } = checks;
		console.log(
			`  Citation labels: ${citationLabels.join(", ") || "none"} | ` +
			`Invalid references: ${invalidCitationLabels.join(", ") || "none"}`,
		);
		if (evidence) {
			console.log(
				`  Evidence groups: ${evidence.retrieved.coveredGroups}/${evidence.requiredGroups} retrieved, ` +
				`${evidence.cited.coveredGroups}/${evidence.requiredGroups} cited`,
			);
		}
		if (checks.unanswerableWithCitations) {
			console.log("  Review: unanswerable case contains citations.");
		}
	}

	const checks = results.flatMap((result) => result.checks ? [result.checks] : []);
	const evidence = checks.flatMap((check) => check.evidence ? [check.evidence] : []);
	const summary = {
		cases: cases.length,
		responses: checks.length,
		requestOrResponseErrors: cases.length - checks.length,
		casesWithCitations: checks.filter((check) => check.citationLabels.length > 0).length,
		casesWithInvalidCitationNumbers: checks.filter((check) => check.allCitationNumbersValid === false).length,
		casesWithRequiredEvidence: evidence.length,
		casesWithFullRetrievedEvidence: evidence.filter((coverage) => coverage.retrieved.fullCoverage).length,
		casesWithFullCitedEvidence: evidence.filter((coverage) => coverage.cited.fullCoverage).length,
		unanswerableResponses: results.filter((result) => !result.answerable && result.checks).length,
		unanswerableWithCitations: checks.filter((check) => check.unanswerableWithCitations).length,
	};

	await mkdir(path.dirname(outputPath), { recursive: true });
	await writeFile(outputPath, `${JSON.stringify({ summary, results }, null, 2)}\n`, "utf8");

	console.log("\nGeneration evaluation summary");
	console.log(`Responses: ${summary.responses}/${summary.cases} | Request or response errors: ${summary.requestOrResponseErrors}`);
	console.log(`Responses with citations: ${summary.casesWithCitations} | With invalid references: ${summary.casesWithInvalidCitationNumbers}`);
	console.log(`Full retrieved evidence: ${summary.casesWithFullRetrievedEvidence}/${summary.casesWithRequiredEvidence}`);
	console.log(`Full cited evidence when all groups were retrieved: ${summary.casesWithFullCitedEvidence}/${summary.casesWithFullRetrievedEvidence}`);
	console.log(`Unanswerable responses with citations: ${summary.unanswerableWithCitations}/${summary.unanswerableResponses} (review)`);
	console.log(`Results saved to ${path.relative(process.cwd(), outputPath)}`);
	if (summary.requestOrResponseErrors > 0) process.exitCode = 1;
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
