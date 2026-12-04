#!/usr/bin/env node
// Provenance check for the learnharness copy: per-block blame tags, overlap scan, class lists.
// Method and rules: packages/agents/standards/provenance.md. Class lists come from the provenance doc at runtime.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const DEFAULT_DOC = "docs/provenance/learnharness.md";
const COPY_COMMIT = "060c20cf";
const BASE_COMMIT = "cac546a8";
const DEFAULT_ROOTS = ["apps/console/src/systems", "apps/console/src/shared", "apps/console/tests"];
const THRESHOLD = 0.7;
const MIN_SHARED = 8;
const MIN_LEN = 25; // trimmed characters
const MIN_ALNUM = 12; // letters/digits, so punctuation-heavy lines do not count

const git = (repo, args) =>
	execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "pipe"] });

/** Parse the "Files per class" lists of the provenance doc into {a, b, c} path arrays. */
export function parseClasses(text) {
	const out = { a: [], b: [], c: [] };
	const start = text.indexOf("## Files per class");
	if (start < 0) throw new Error('provenance doc has no "## Files per class" section');
	let cur = null;
	for (const line of text.slice(start).split("\n").slice(1)) {
		if (/^## /.test(line)) break;
		const d = /^<details><summary>\(([abc])\)/.exec(line);
		if (d) cur = d[1];
		else if (/^<details>/.test(line)) cur = null;
		else if (/^<\/details>/.test(line)) cur = null;
		else if (cur) {
			const m = /^- `([^`]+)`/.exec(line);
			if (m) out[cur].push(m[1]);
		}
	}
	return out;
}

const DECL = /^(export\s+)?(default\s+)?(declare\s+)?(abstract\s+)?(async\s+)?(function\*?|class|const|let|var|type|interface|enum|namespace)\b/;
const OTHER_TOP = /^(export\s*[{*]|module\.exports|exports\.)/;
const MEMBER = /^(?:(?:public|private|protected|static|readonly|async|get|set|abstract|override|declare)\s+)*[#\w$]+\s*[(<:=?!]/;
const CONTROL = /^(if|for|while|return|switch|else|case|try|catch|do|throw|await|break|continue|default)\b/;

/** Split file lines into blocks: top-level declarations, import runs, and class members. */
export function findBlocks(texts) {
	const starts = []; // {i, name}
	let unit = null; // indent unit of the file, learned from the first indented line
	let inClass = false;
	let lastImport = -2;
	texts.forEach((t, i) => {
		const ws = /^[\t ]*/.exec(t)[0];
		const body = t.slice(ws.length);
		if (!body) return;
		if (ws && unit === null) unit = ws;
		if (!ws) {
			if (/^import\b/.test(body)) {
				if (lastImport !== starts.length - 1 || starts.length === 0) starts.push({ i, name: "imports" });
				lastImport = starts.length - 1;
				inClass = false;
			} else if (DECL.test(body) || OTHER_TOP.test(body)) {
				starts.push({ i, name: body.slice(0, 70) });
				inClass = /^(export\s+)?(default\s+)?(declare\s+)?(abstract\s+)?class\b/.test(body);
			}
		} else if (inClass && ws === unit && MEMBER.test(body) && !CONTROL.test(body)) {
			starts.push({ i, name: "  " + body.slice(0, 68) });
		}
	});
	// pull leading comments/decorators into the block they describe
	for (let k = 0; k < starts.length; k++) {
		let s = starts[k].i;
		const floor = k ? starts[k - 1].i + 1 : 0;
		while (s - 1 >= floor && /^\s*(\/\/|\/\*|\*|@)/.test(texts[s - 1])) s--;
		starts[k].i = s;
	}
	const blocks = [];
	if (starts.length === 0 || starts[0].i > 0) blocks.push({ start: 0, name: "(header)" });
	for (const s of starts) blocks.push({ start: s.i, name: s.name });
	return blocks.map((b, k) => ({ ...b, end: k + 1 < blocks.length ? blocks[k + 1].start : texts.length }));
}

export const tagOf = (up, wp) => {
	const n = up + wp;
	if (n === 0) return "wolfpack";
	if (wp / n >= THRESHOLD) return "wolfpack";
	if (up / n >= THRESHOLD) return "upstream";
	return "mixed";
};

function blameFile(repo, ref, file, copy) {
	const raw = git(repo, ["blame", "-w", "-M", "-C", "-C", "--line-porcelain", ref, "--", file]);
	const lines = [];
	let sha = "";
	for (const l of raw.split("\n")) {
		if (/^[0-9a-f]{40} /.test(l)) sha = l.slice(0, 40);
		else if (l.startsWith("\t")) lines.push({ up: sha.startsWith(copy) || copy.startsWith(sha.slice(0, copy.length)), text: l.slice(1) });
	}
	const blocks = findBlocks(lines.map((x) => x.text)).map((b) => {
		const slice = lines.slice(b.start, b.end);
		const up = slice.filter((x) => x.up).length;
		const wp = slice.length - up;
		return { name: b.name, from: b.start + 1, to: b.end, lines: slice.length, upstream: up, wolfpack: wp, tag: tagOf(up, wp) };
	});
	const up = lines.filter((x) => x.up).length;
	return { file, lines: lines.length, upstream: up, wolfpack: lines.length - up, blocks };
}

const sig = (l) => {
	if (l.length < MIN_LEN) return false;
	if (/^import\b/.test(l) || /^export\s+(\*|\{[^}]*\}\s+from)/.test(l)) return false;
	return (l.match(/[A-Za-z0-9]/g) ?? []).length >= MIN_ALNUM;
};
const sigLines = (text) => text.split("\n").map((l) => l.trim()).filter(sig);

const walk = (dir) =>
	existsSync(dir)
		? readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
				e.isDirectory() ? (e.name === "node_modules" ? [] : walk(join(dir, e.name))) : /\.(tsx?|mjs|js)$/.test(e.name) ? [join(dir, e.name)] : [],
			)
		: [];

function overlap(repo, base, roots, classes) {
	const owner = new Map(); // line -> first (a)/(b) file that has it
	for (const f of [...classes.a, ...classes.b]) {
		let t;
		try {
			t = git(repo, ["show", `${base}:${f}`]);
		} catch {
			continue;
		}
		for (const l of sigLines(t)) if (!owner.has(l)) owner.set(l, f);
	}
	const flagged = [];
	for (const r of roots) {
		for (const f of walk(join(repo, r))) {
			const distinct = new Set(sigLines(readFileSync(f, "utf8")));
			const from = {};
			let n = 0;
			for (const l of distinct) {
				const o = owner.get(l);
				if (o) {
					n++;
					from[o] = (from[o] ?? 0) + 1;
				}
			}
			if (n >= MIN_SHARED) flagged.push({ file: relative(repo, f), shared: n, significant: distinct.size, from });
		}
	}
	return flagged;
}

function parseArgs(argv) {
	const opts = { json: false, ref: "origin/restructure", base: BASE_COMMIT, repo: ".", doc: DEFAULT_DOC, copy: COPY_COMMIT };
	const rest = [];
	const val = { "--ref": "ref", "--base": "base", "--repo": "repo", "--doc": "doc", "--copy-commit": "copy" };
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--json") opts.json = true;
		else if (val[argv[i]]) opts[val[argv[i]]] = argv[++i];
		else rest.push(argv[i]);
	}
	return { opts, rest };
}

function main() {
	const [cmd, ...argv] = process.argv.slice(2);
	const { opts, rest } = parseArgs(argv);
	const loadClasses = () => parseClasses(readFileSync(join(opts.repo, opts.doc), "utf8"));
	const print = (v) => console.log(JSON.stringify(v, null, 2));
	if (cmd === "classes") {
		const c = loadClasses();
		if (opts.json) return print(c);
		for (const k of ["a", "b", "c"]) {
			console.log(`(${k}) ${c[k].length} files`);
			for (const f of c[k]) console.log(`  ${f}`);
		}
		return;
	}
	if (cmd === "blame") {
		if (!rest.length) throw new Error("usage: blame [--ref <ref>] <files...>");
		const c = loadClasses();
		const results = rest.map((f) => {
			const cls = c.a.includes(f) ? "a" : c.b.includes(f) ? "b" : c.c.includes(f) ? "c" : "unlisted";
			return { class: cls, ...blameFile(opts.repo, opts.ref, f, opts.copy) };
		});
		if (opts.json) return print(results);
		for (const r of results) {
			const pct = r.lines ? Math.round((100 * r.wolfpack) / r.lines) : 0;
			console.log(`## ${r.file} [class ${r.class}]: ${r.lines} lines, wolfpack ${r.wolfpack} (${pct}%), upstream ${r.upstream}`);
			if (r.class === "c" || r.class === "unlisted") console.log("  (c)/unlisted: port, change only imports; blocks below are for information");
			for (const b of r.blocks)
				console.log(`  ${String(b.from).padStart(5)}-${String(b.to).padEnd(5)} ${b.tag.padEnd(9)} ${String(b.lines).padStart(4)}l wp ${b.wolfpack} up ${b.upstream}  ${b.name}`);
		}
		return;
	}
	if (cmd === "overlap") {
		const roots = rest.length ? rest : DEFAULT_ROOTS;
		const flagged = overlap(opts.repo, opts.base, roots, loadClasses());
		if (opts.json) print(flagged);
		else if (!flagged.length) console.log(`overlap: clean (no file shares >= ${MIN_SHARED} significant lines with an (a)/(b) file at ${opts.base})`);
		else
			for (const f of flagged) {
				const src = Object.entries(f.from).sort((x, y) => y[1] - x[1]).slice(0, 2).map(([k, v]) => `${k}:${v}`).join(", ");
				console.log(`${f.shared}/${f.significant}\t${f.file}\t<= ${src}`);
			}
		if (flagged.length) process.exitCode = 1;
		return;
	}
	console.error("usage: provenance-check.mjs <blame|overlap|classes> [--json] [--repo dir] [--doc path] ...");
	process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
	try {
		main();
	} catch (e) {
		console.error(`provenance-check: ${e.message.split("\n")[0]}`);
		process.exitCode = 2;
	}
}
