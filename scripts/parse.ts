/**
 * Parses data/BIAU1.TXT (Taiwan ToE 字頻總表) into JSON.
 *
 * The file is Big5-encoded with embedded box-drawing characters and ~fb…;
 * formatting directives. Each data page is bracketed by ╔…╗/╚…╝ borders and
 * contains rows of: 字頻序號 │ 字 │ 部首 │ 筆畫 ║ 出現頻次 │ 累積頻次 │ 累積百分比.
 *
 * A handful of trailing rows use Big5 EUDC characters (0xFA-0xFE leading byte)
 * with no Unicode mapping; we preserve them as `{ eudc: "fbXX" }` so no data
 * is silently dropped.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const INPUT = resolve(HERE, "../data/BIAU1.TXT");
const OUTPUT = resolve(HERE, "../biau1.json");

type Char = string | { eudc: string };

interface Entry {
	rank: number;
	character: Char;
	radical: Char;
	strokes: number;
	frequency: number;
	cumulativeFrequency: number;
	cumulativePercent: number;
}

// Row column separator: ║ = 0xF9 0xF8, │ = 0xA2 0x78.
// A data row begins with leading spaces + ║ and ends with ║ + CRLF.
// Layout (after the leading ║):
//   "     1  " │ " X " │ "X" │ "08" ║ "  N " │ "  N " │ "  N.NNN " ║

const HEAVY_BAR = [0xf9, 0xf8] as const;
const LIGHT_BAR = [0xa2, 0x78] as const;

function findBytes(
	buf: Uint8Array,
	pattern: readonly number[],
	from: number,
	to: number,
): number {
	outer: for (let i = from; i <= to - pattern.length; i++) {
		for (let j = 0; j < pattern.length; j++) {
			if (buf[i + j] !== pattern[j]) continue outer;
		}
		return i;
	}
	return -1;
}

function decodeBig5Cell(bytes: Uint8Array): Char {
	// EUDC ranges (Big5 user-defined): lead byte 0xFA-0xFE, or the ToE-specific
	// extension at 0xF9 paired with a non-formatting trail byte. The ~fb format
	// markers never appear inside a cell, so any 0xF9 here is a real character.
	for (let i = 0; i < bytes.length; i++) {
		const b = bytes[i]!;
		if (b >= 0xfa && b <= 0xfe) {
			return { eudc: hex2(b) + hex2(bytes[i + 1] ?? 0) };
		}
	}
	const decoded = new TextDecoder("big5", { fatal: false }).decode(bytes).trim();
	// TextDecoder maps unknown bytes to U+FFFD; surface those as eudc fallbacks
	// so callers can tell "real character" from "lost in decoding".
	if (decoded.includes("�") || decoded === "") {
		// Walk pair-wise to extract every double-byte that failed.
		const out: string[] = [];
		for (let i = 0; i + 1 < bytes.length; i += 2) {
			out.push(hex2(bytes[i]!) + hex2(bytes[i + 1]!));
		}
		return { eudc: out.join("") };
	}
	return decoded;
}

function hex2(n: number): string {
	return n.toString(16).padStart(2, "0");
}

function splitRow(buf: Uint8Array, start: number, end: number): Uint8Array[] {
	// Within a row (between the opening and closing ║), columns are separated
	// by either │ (light) or ║ (heavy — the rank/radical-vs-frequency divider).
	const cells: Uint8Array[] = [];
	let cursor = start;
	while (cursor < end) {
		const light = findBytes(buf, LIGHT_BAR, cursor, end);
		const heavy = findBytes(buf, HEAVY_BAR, cursor, end);
		let next = -1;
		let width = 0;
		if (light !== -1 && (heavy === -1 || light < heavy)) {
			next = light;
			width = LIGHT_BAR.length;
		} else if (heavy !== -1) {
			next = heavy;
			width = HEAVY_BAR.length;
		}
		if (next === -1) {
			cells.push(buf.slice(cursor, end));
			break;
		}
		cells.push(buf.slice(cursor, next));
		cursor = next + width;
	}
	return cells;
}

function asciiTrim(bytes: Uint8Array): string {
	let s = 0;
	let e = bytes.length;
	while (s < e && bytes[s] === 0x20) s++;
	while (e > s && bytes[e - 1] === 0x20) e--;
	return new TextDecoder("ascii").decode(bytes.slice(s, e));
}

function parse(buf: Uint8Array): Entry[] {
	const entries: Entry[] = [];
	let i = 0;
	while (i < buf.length) {
		// Find the opening ║ on this line; bail at EOF.
		const open = findBytes(buf, HEAVY_BAR, i, buf.length);
		if (open === -1) break;
		// Each row ends at the next CRLF.
		let eol = open;
		while (eol < buf.length && buf[eol] !== 0x0d && buf[eol] !== 0x0a) eol++;
		// Within [open+2, eol), expect a closing ║. Anything else (header rows,
		// border separators with ╟/╢, page footers) is skipped.
		const close = findBytes(buf, HEAVY_BAR, open + HEAVY_BAR.length, eol);
		if (close === -1) {
			i = eol + 1;
			continue;
		}

		const cells = splitRow(buf, open + HEAVY_BAR.length, eol);
		// A data row yields exactly 7 cells (rank, char, radical, strokes,
		// frequency, cumFreq, cumPct). Header/border rows yield different counts
		// or non-numeric content and are filtered out.
		if (cells.length !== 7) {
			i = eol + 1;
			continue;
		}

		const rankStr = asciiTrim(cells[0]!);
		if (!/^\d+$/.test(rankStr)) {
			i = eol + 1;
			continue;
		}

		entries.push({
			rank: Number(rankStr),
			character: decodeBig5Cell(cells[1]!),
			radical: decodeBig5Cell(cells[2]!),
			strokes: Number(asciiTrim(cells[3]!)),
			frequency: Number(asciiTrim(cells[4]!)),
			cumulativeFrequency: Number(asciiTrim(cells[5]!)),
			cumulativePercent: Number(asciiTrim(cells[6]!)),
		});

		i = eol + 1;
	}
	return entries;
}

const buf = new Uint8Array(readFileSync(INPUT));
const entries = parse(buf);

const totalFrequency = entries.reduce((sum, e) => sum + e.frequency, 0);
const eudcCount = entries.filter(
	(e) => typeof e.character !== "string" || typeof e.radical !== "string",
).length;

const headers = [
	"rank",
	"character",
	"radical",
	"strokes",
	"frequency",
	"cumulativeFrequency",
	"cumulativePercent",
] as const;

const json = {
	metadata: {
		source: "BIAU1.TXT",
		title: "字頻總表",
		totalCharacters: entries.length,
		totalFrequency,
	},
	headers,
	data: entries.map((e) => [
		e.rank,
		e.character,
		e.radical,
		e.strokes,
		e.frequency,
		e.cumulativeFrequency,
		e.cumulativePercent,
	]),
};

writeFileSync(OUTPUT, JSON.stringify(json) + "\n");

console.log(
	`Parsed ${entries.length} entries (total frequency ${totalFrequency}, ` +
		`${eudcCount} rows with EUDC characters) → ${OUTPUT}`,
);
