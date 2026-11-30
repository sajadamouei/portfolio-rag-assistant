type EvidenceGroup = { sourceId: string; sections: string[] };
type Source = { number: number; sourceId?: string; section?: string };

function evidenceCoverage(groups: EvidenceGroup[], sources: Source[]) {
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

export function checkAnswer(
	item: { answerable: boolean; requiredEvidence: EvidenceGroup[] },
	{ answer, sources }: { answer: string; sources: Source[] },
) {
	const groups = answer.matchAll(/\[\s*Source\s+-?\d+\s*(?:,\s*Source\s+-?\d+\s*)*\]/gi);
	const citations = Array.from(groups).flatMap(([group]) =>
		Array.from(group.matchAll(/Source\s+(-?\d+)/gi), ([reference, digits]) => ({
			label: `[${reference}]`,
			sourceNumber: Number(digits),
		})),
	);
	const returnedNumbers = new Set(sources.map(({ number }) => number));
	const validCitedNumbers = new Set(citations
		.map(({ sourceNumber }) => sourceNumber)
		.filter((number) => Number.isSafeInteger(number) && number > 0 && returnedNumbers.has(number)));
	const citedSources = sources.filter(({ number }) => validCitedNumbers.has(number));
	const citationLabels = [...new Set(citations.map(({ label }) => label))];
	const invalidCitationLabels = [...new Set(citations
		.filter(({ sourceNumber }) => !validCitedNumbers.has(sourceNumber))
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
