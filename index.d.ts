export type Biau1Row = [
	rank: number,
	character: string,
	radical: string,
	strokes: number,
	frequency: number,
	cumulativeFrequency: number,
	cumulativePercent: number,
];

export interface Biau1Data {
	metadata: {
		source: string;
		title: string;
		totalCharacters: number;
		totalFrequency: number;
	};
	headers: [
		"rank",
		"character",
		"radical",
		"strokes",
		"frequency",
		"cumulativeFrequency",
		"cumulativePercent",
	];
	data: Biau1Row[];
}

declare const biau1: Biau1Data;
export default biau1;
