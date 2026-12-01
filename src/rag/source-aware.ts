import { embedQuery } from "./retrieve";

// Titles and source IDs come from the Markdown sources in content/.
const PROJECT_SOURCES = [
	{
		sourceId: "ai-course-builder",
		title: "AgoCourse - AI Course Builder Platform",
		aliases: ["AgoCourse", "AI Course Builder"],
	},
	{
		sourceId: "dry-eye-classification",
		title: "Classifying Dry Eye Disease Patients from Healthy Controls Using Machine Learning and Metabolomics Data",
		aliases: [
			"dry eye classification",
			"dry eye disease classification",
			"dry eye research",
			"dry eye project",
			"dry eye study",
			"dry eye machine learning study",
		],
	},
	{
		sourceId: "propertyops-ai-investigator",
		title: "PropertyOps AI Investigator - Agentic HVAC Investigation Demo",
		aliases: [
			"PropertyOps",
			"PropertyOps AI",
			"PropertyOps AI Investigator",
			"PropertyOps Investigator",
		],
	},
];

const MAX_CHUNKS = 6;
const SINGLE_QUERY_TOP_K = 6;

type ProjectSource = { sourceId: string; title: string };
type Search = { filter: { sourceId: string } | null; topK: number };
type SearchResult = Search & { candidateIds: string[]; error?: string };

export type SourceAwareRetrieval = {
	query: string;
	mode: "source-aware" | "single-query";
	detectedSources: ProjectSource[];
	searches: SearchResult[];
	chunks: VectorizeMatch[];
	retrievalMs: number;
	embeddingError?: string;
};

function normalize(text: string): string {
	return text.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

function detectSources(query: string): ProjectSource[] {
	const normalizedQuery = ` ${normalize(query)} `;
	return PROJECT_SOURCES
		.filter(({ title, aliases }) =>
			[title, ...aliases].some((name) =>
				normalizedQuery.includes(` ${normalize(name)} `),
			),
		)
		.map(({ sourceId, title }) => ({ sourceId, title }));
}

function selectChunks(rankedLists: VectorizeMatch[][]): VectorizeMatch[] {
	const selected = new Map<string, VectorizeMatch>();
	const ranks = Math.max(0, ...rankedLists.map((list) => list.length));
	for (let rank = 0; rank < ranks; rank++) {
		for (const list of rankedLists) {
			const chunk = list[rank];
			if (chunk === undefined || selected.has(chunk.id)) continue;
			selected.set(chunk.id, chunk);
			if (selected.size === MAX_CHUNKS) return [...selected.values()];
		}
	}
	return [...selected.values()];
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function retrieveSourceAwareKnowledge(
	env: Env,
	query: string,
): Promise<SourceAwareRetrieval> {
	const startedAt = performance.now();
	const detectedSources = detectSources(query);
	const mode = detectedSources.length > 1 ? "source-aware" : "single-query";
	const result = { query, mode, detectedSources } as const;

	let vector: number[];
	try {
		vector = await embedQuery(env.AI, query);
	} catch (error) {
		return {
			...result,
			searches: [],
			chunks: [],
			retrievalMs: performance.now() - startedAt,
			embeddingError: errorMessage(error),
		};
	}

	const searches: Search[] = mode === "source-aware"
		? detectedSources.map(({ sourceId }) => ({ filter: { sourceId }, topK: MAX_CHUNKS }))
		: [{ filter: null, topK: SINGLE_QUERY_TOP_K }];
	const results = await Promise.all(searches.map(async (search) => {
		const { filter, topK } = search;
		try {
			const { matches } = await env.VECTORIZE.query(vector, {
				topK,
				returnMetadata: "all",
				...(filter ? { filter } : {}),
			});
			return { search, matches };
		} catch (error) {
			return { search: { ...search, error: errorMessage(error) }, matches: [] };
		}
	}));
	const chunks = selectChunks(results.map(({ matches }) => matches));
	return {
		...result,
		searches: results.map(({ search, matches }) => ({
			...search,
			candidateIds: matches.map(({ id }) => id),
		})),
		chunks,
		retrievalMs: performance.now() - startedAt,
	};
}
