const RETRIEVAL_URL = "http://127.0.0.1:8787/retrieve-test";
const TOP_K = 3;
const originalQuestion = "How were the dry eye research and AgoCourse evaluated differently?";

const subqueries = [
	{
		label: "A",
		question: "What cross-validation design and hyperparameter tuning procedure were used in the dry eye research?",
	},
	{
		label: "B",
		question: "How was AgoCourse evaluated with users?",
	},
];

const requiredEvidence = [
	{
		sourceId: "dry-eye-classification",
		section: "Experimental design and validation",
	},
	{
		sourceId: "ai-course-builder",
		section: "Validation",
	},
];

type RetrievedChunk = {
	id: string;
	score: number;
	metadata?: { sourceId?: string; section?: string };
};

type RetrievalResponse = {
	matches: { matches: RetrievedChunk[] };
};

type Subquery = (typeof subqueries)[number];
type SubqueryResult = Subquery & { chunks: RetrievedChunk[] };

async function retrieve(subquery: Subquery): Promise<SubqueryResult> {
	const url = `${RETRIEVAL_URL}?q=${encodeURIComponent(subquery.question)}`;
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(
			`Retrieval failed for subquery ${subquery.label}: HTTP ${response.status} ${await response.text()}`,
		);
	}

	const result = (await response.json()) as RetrievalResponse;
	return { ...subquery, chunks: result.matches.matches.slice(0, TOP_K) };
}

function mergeResults(results: SubqueryResult[]) {
	const byChunkId = new Map<string, { chunk: RetrievedChunk; ranks: string[] }>();
	for (let index = 0; index < TOP_K; index++) {
		for (const { label, chunks } of results) {
			const chunk = chunks[index];
			if (chunk === undefined) continue;

			const rank = `${label} #${index + 1}`;
			const existing = byChunkId.get(chunk.id);
			if (existing) {
				existing.ranks.push(rank);
			} else {
				byChunkId.set(chunk.id, { chunk, ranks: [rank] });
			}
		}
	}
	return [...byChunkId.values()].map((entry, index) => ({
		...entry,
		number: index + 1,
	}));
}

function describeChunk({ id, metadata }: RetrievedChunk) {
	return `${metadata?.sourceId ?? "unknown source"} / ${metadata?.section ?? "unknown section"} (${id})`;
}

async function main() {
	console.log(`Original question: ${originalQuestion}`);
	const results = await Promise.all(subqueries.map(retrieve));

	for (const { label, question, chunks } of results) {
		console.log(`\nSubquery ${label}: ${question}`);
		if (chunks.length === 0) console.log("  No chunks returned.");
		for (const [index, chunk] of chunks.entries()) {
			console.log(
				`  ${label} #${index + 1} ${describeChunk(chunk)} | score ${chunk.score}`,
			);
		}
	}

	const sources = mergeResults(results);
	console.log(`\nCombined evidence (${sources.length} chunks)`);
	for (const { number, chunk, ranks } of sources) {
		console.log(`  [Source ${number}] ${describeChunk(chunk)} | ${ranks.join(", ")}`);
	}

	console.log("\nRequired evidence");
	let foundSections = 0;
	for (const { sourceId, section } of requiredEvidence) {
		const matches = sources.filter(({ chunk }) =>
			chunk.metadata?.sourceId === sourceId && chunk.metadata.section === section,
		);
		if (matches.length > 0) foundSections++;
		const references = matches.map(({ number }) => `[Source ${number}]`).join(", ");
		console.log(`  ${sourceId} / ${section}: ${references || "missing"}`);
	}
	console.log(`Both required sections present: ${foundSections === requiredEvidence.length ? "YES" : "NO"}`);
}

main().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
