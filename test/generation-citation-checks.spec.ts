import { describe, expect, it } from "vitest";
import { checkAnswer } from "../scripts/generation-citation-checks";

describe("generation evaluation citation checks", () => {
	const dryEyeEvidence = { sourceId: "dry-eye-classification", sections: ["Results"] };
	const courseEvidence = { sourceId: "ai-course-builder", sections: ["Validation"] };
	const item = { answerable: true, requiredEvidence: [dryEyeEvidence, courseEvidence] };
	const sources = [
		{ number: 1, sourceId: "ai-course-builder", section: "Overview" },
		{ number: 2, sourceId: "dry-eye-classification", section: "Results" },
		{ number: 3, sourceId: "dry-eye-classification", section: "Methods" },
		{ number: 4, sourceId: "ai-course-builder", section: "Validation" },
	];

	it("checks a single citation independently of required evidence coverage", () => {
		const checks = checkAnswer(item, { answer: "Dry eye results [Source 2].", sources });

		expect(checks).toMatchObject({
			citationLabels: ["[Source 2]"],
			invalidCitationLabels: [],
			allCitationNumbersValid: true,
			evidence: {
				retrieved: { coveredGroups: 2, fullCoverage: true },
				cited: { coveredGroups: 1, fullCoverage: false, missingGroups: [courseEvidence] },
			},
		});
	});

	it("collects multiple separate citations", () => {
		const checks = checkAnswer(item, { answer: "Dry eye results [Source 2]. Course validation [Source 4].", sources });

		expect(checks.citationLabels).toEqual(["[Source 2]", "[Source 4]"]);
		expect(checks.allCitationNumbersValid).toBe(true);
		expect(checks.evidence?.cited).toMatchObject({ coveredGroups: 2, fullCoverage: true });
	});

	it("counts each citation in a group alongside standalone citations", () => {
		const checks = checkAnswer(item, { answer: "Methods [Source 3]. Comparison [Source 2, Source 4].", sources });

		expect(checks.citationLabels).toEqual(["[Source 3]", "[Source 2]", "[Source 4]"]);
		expect(checks.allCitationNumbersValid).toBe(true);
		expect(checks.evidence?.cited).toMatchObject({ coveredGroups: 2, fullCoverage: true });
	});

	it("does not count repeated references more than once", () => {
		const checks = checkAnswer(item, { answer: "Results [Source 2, Source 2]. More results [Source 2].", sources });

		expect(checks.citationLabels).toEqual(["[Source 2]"]);
		expect(checks.evidence?.cited).toMatchObject({ coveredGroups: 1, fullCoverage: false });
	});

	it("flags out-of-range and missing source numbers while counting valid group members", () => {
		const checks = checkAnswer(item, {
			answer: "Claims [Source 0, Source 2, Source 3, Source 99, Source -1].",
			sources: sources.filter(({ number }) => number !== 3),
		});

		expect(checks.invalidCitationLabels).toEqual(["[Source 0]", "[Source 3]", "[Source 99]", "[Source -1]"]);
		expect(checks.allCitationNumbersValid).toBe(false);
		expect(checks.evidence?.cited).toMatchObject({ coveredGroups: 1, missingGroups: [courseEvidence] });
	});

	it("reports citation validity as unset when the answer contains no citations", () => {
		const checks = checkAnswer(item, { answer: "Source 2 may be relevant. See [other notes].", sources });

		expect(checks).toMatchObject({
			citationLabels: [],
			invalidCitationLabels: [],
			allCitationNumbersValid: null,
			unanswerableWithCitations: false,
			evidence: { cited: { coveredGroups: 0, fullCoverage: false } },
		});
	});
});
