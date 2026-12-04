/**
 * Math delimiter transform (pure). Agents write `\(..\)` and `\[..\]`; the markdown pipeline reads dollar math.
 * Code spans, fences, `$$..$$` spans and escaped delimiters are left alone.
 */

const FENCE = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}|~{3,})/;

/** Rewrites one run of non-fence text. */
function transformRun(src: string): string {
	let out = "";
	let i = 0;
	while (i < src.length) {
		const c = src[i]!;
		if (c === "`") {
			let n = 0;
			while (src[i + n] === "`") n++;
			const close = src.indexOf("`".repeat(n), i + n);
			const end = close === -1 ? i + n : close + n;
			out += src.slice(i, end);
			i = end;
			continue;
		}
		if (c === "\\") {
			const next = src[i + 1];
			if (next === "(") {
				const close = src.indexOf("\\)", i + 2);
				if (close !== -1) {
					out += `$$${src.slice(i + 2, close)}$$`;
					i = close + 2;
					continue;
				}
			} else if (next === "[") {
				const close = src.indexOf("\\]", i + 2);
				if (close !== -1) {
					const body = src.slice(i + 2, close);
					const lineStart = src.lastIndexOf("\n", i - 1) + 1;
					const before = src.slice(lineStart, i);
					const nl = src.indexOf("\n", close + 2);
					const after = src.slice(close + 2, nl === -1 ? src.length : nl);
					if (before === "" && after.trim() === "") out += `$$\n${body.trim()}\n$$`;
					else if (before !== "" && before.trim() === "") out += `$$${body.trim()}$$`;
					else out += `\n\n$$\n${body.trim()}\n$$\n\n`;
					i = close + 2;
					continue;
				}
			}
			// An escaped character (`\\`, `\$`, an unbalanced opener): copied whole, never a delimiter.
			out += src.slice(i, i + 2);
			i += 2;
			continue;
		}
		if (c === "$") {
			if (src[i + 1] === "$") {
				const close = src.indexOf("$$", i + 2);
				const end = close === -1 ? src.length : close + 2;
				out += src.slice(i, end);
				i = end;
				continue;
			}
			const span = singleDollarSpan(src, i);
			if (span) {
				out += `$${span.body.replace(/\\\$/g, "\\text{\\textdollar}")}$`;
				i = span.end;
				continue;
			}
		}
		out += c;
		i++;
	}
	return out;
}

/** `$..$` on one line: opens before a non-space, closes at an unescaped `$` that is not followed by a digit. */
function singleDollarSpan(src: string, at: number): { body: string; end: number } | null {
	const first = src[at + 1];
	if (first === undefined || /\s/.test(first)) return null;
	for (let j = at + 1; j < src.length; j++) {
		const ch = src[j]!;
		if (ch === "\n") return null;
		if (ch === "\\") {
			j++;
			continue;
		}
		if (ch === "$") {
			if (/\d/.test(src[j + 1] ?? "")) return null;
			return { body: src.slice(at + 1, j), end: j + 1 };
		}
	}
	return null;
}

export function transformMathDelimiters(markdown: string): string {
	if (!/[\\$]/.test(markdown)) return markdown;
	const out: string[] = [];
	let buf: string[] = [];
	let fence: { ch: string; len: number } | null = null;
	const flush = () => {
		if (buf.length) out.push(transformRun(buf.join("\n")));
		buf = [];
	};
	for (const line of markdown.split("\n")) {
		const m = FENCE.exec(line);
		if (fence) {
			out.push(line);
			if (m && m[1]![0] === fence.ch && m[1]!.length >= fence.len) fence = null;
		} else if (m) {
			flush();
			out.push(line);
			fence = { ch: m[1]![0]!, len: m[1]!.length };
		} else buf.push(line);
	}
	flush();
	return out.join("\n");
}
