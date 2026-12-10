/**
 * Read-only command guard for `guarded_bash` (see safe-bash.ts).
 *
 * A denylist, not an allowlist: interpreters (python3, node, perl -e) stay
 * usable. The command is tokenised (quotes, `; && || | &` and newlines), then
 * every simple command is checked, recursing into `$(...)`, backticks,
 * `ssh host '<cmd>'`, `bash -c`, `su -c`, `sudo <cmd>`, `xargs <cmd>`,
 * `find -exec <cmd>` and similar wrappers. Pure functions, no I/O.
 *
 * `wolfpack run test` is allowed on purpose: it writes queue and cache files under ~/.wolfpack and ~/.cache, never the
 * checkout, and agents are routed to it (see routeTestCommand below).
 *
 * Known gap: an interpreter can still write or delete (`python3 -c
 * "os.remove(...)"`); that is covered by read-only accounts on the hosts.
 */

import { spawnSync } from "node:child_process";

class GuardBlock extends Error {}
class ParseError extends Error {}

interface Word {
	text: string;
	/** Contains an expansion ($var, $(...), backticks), so its value is unknown. */
	dyn: boolean;
}
interface Redirect {
	op: string;
	target: Word;
}
interface Segment {
	words: Word[];
	redirects: Redirect[];
}
interface Ctx {
	/** Inside an ssh/remote command string: /tmp is not scratch space there. */
	remote: boolean;
	depth: number;
}

const MAX_DEPTH = 8;

// ── Tokeniser ───────────────────────────────────────────────────────────────

/** Index of the `)` matching the `(` at `open`, skipping quotes and escapes. */
function findClose(src: string, open: number): number {
	let depth = 0;
	for (let i = open; i < src.length; i++) {
		const c = src[i];
		if (c === "\\") i++;
		else if (c === "'") {
			const end = src.indexOf("'", i + 1);
			if (end < 0) throw new ParseError("unterminated quote");
			i = end;
		} else if (c === '"') {
			i++;
			while (i < src.length && src[i] !== '"') {
				if (src[i] === "\\") i++;
				i++;
			}
			if (i >= src.length) throw new ParseError("unterminated quote");
		} else if (c === "(") depth++;
		else if (c === ")" && --depth === 0) return i;
	}
	throw new ParseError("unterminated $( ... )");
}

function parse(src: string): { segments: Segment[]; subs: string[] } {
	const segments: Segment[] = [];
	const subs: string[] = [];
	let cur: Segment = { words: [], redirects: [] };
	const flush = () => {
		if (cur.words.length || cur.redirects.length) segments.push(cur);
		cur = { words: [], redirects: [] };
	};
	const n = src.length;

	/** Read one shell word starting at `start`; returns it and the next index. */
	const readWord = (start: number): { word: Word; next: number } => {
		let i = start;
		let text = "";
		let dyn = false;
		const sub = (open: number): number => {
			const close = findClose(src, open);
			subs.push(src.slice(open + 1, close));
			dyn = true;
			text += "$SUBST";
			return close;
		};
		const backtick = (open: number): number => {
			let j = open + 1;
			while (j < n && src[j] !== "`") j += src[j] === "\\" ? 2 : 1;
			if (j >= n) throw new ParseError("unterminated backtick");
			subs.push(src.slice(open + 1, j).replace(/\\`/g, "`"));
			dyn = true;
			text += "$SUBST";
			return j;
		};
		while (i < n && !/[\s;|&<>()]/.test(src[i])) {
			const c = src[i];
			if (c === "\\") {
				if (i + 1 >= n) throw new ParseError("trailing backslash");
				if (src[i + 1] !== "\n") text += src[i + 1];
				i += 2;
			} else if (c === "'") {
				const end = src.indexOf("'", i + 1);
				if (end < 0) throw new ParseError("unterminated quote");
				text += src.slice(i + 1, end);
				i = end + 1;
			} else if (c === '"') {
				i++;
				while (i < n && src[i] !== '"') {
					if (src[i] === "\\" && i + 1 < n) {
						if ("$`\"\\\n".includes(src[i + 1])) {
							if (src[i + 1] !== "\n") text += src[i + 1];
						} else text += src[i] + src[i + 1];
						i += 2;
					} else if (src[i] === "$" && src[i + 1] === "(") i = sub(i + 1) + 1;
					else if (src[i] === "`") i = backtick(i) + 1;
					else {
						if (src[i] === "$") dyn = true;
						text += src[i++];
					}
				}
				if (i >= n) throw new ParseError("unterminated quote");
				i++;
			} else if (c === "$" && src[i + 1] === "(") i = sub(i + 1) + 1;
			else if (c === "`") i = backtick(i) + 1;
			else if (c === "$" && src[i + 1] === "'") {
				const end = src.indexOf("'", i + 2);
				if (end < 0) throw new ParseError("unterminated quote");
				text += src.slice(i + 2, end);
				i = end + 1;
			} else if (c === "$" && src[i + 1] === "{") {
				const end = src.indexOf("}", i);
				if (end < 0) throw new ParseError("unterminated ${");
				text += src.slice(i, end + 1);
				dyn = true;
				i = end + 1;
			} else {
				if (c === "$") dyn = true;
				text += c;
				i++;
			}
		}
		return { word: { text, dyn }, next: i };
	};

	let i = 0;
	while (i < n) {
		const c = src[i];
		if (c === " " || c === "\t" || c === "\r") {
			i++;
			continue;
		}
		if (c === "\\" && src[i + 1] === "\n") {
			i += 2;
			continue;
		}
		if (c === "#") {
			while (i < n && src[i] !== "\n") i++;
			continue;
		}
		if (c === "\n" || c === ";" || c === "|" || c === "(" || c === ")" || (c === "&" && src[i + 1] !== ">")) {
			flush();
			i++;
			continue;
		}
		// Redirects: [fd]>file, >>, >|, >&, &>, &>>, <, <<<, <&, <>, and <( ) / >( ).
		let j = i;
		while (/[0-9]/.test(src[j] ?? "")) j++;
		const fdPrefix = j > i && (src[j] === ">" || src[j] === "<");
		const opStart = fdPrefix ? j : i;
		const oc = src[opStart];
		if (oc === ">" || oc === "<" || (oc === "&" && src[opStart + 1] === ">")) {
			let op = oc;
			let k = opStart + 1;
			if (oc === "&") {
				op = ">";
				k++;
				if (src[k] === ">") k++;
			} else if (src[k] === "(") {
				const close = findClose(src, k);
				subs.push(src.slice(k + 1, close));
				cur.words.push({ text: "/dev/fd/63", dyn: false });
				i = close + 1;
				continue;
			} else if (oc === "<" && src[k] === "<") {
				if (src[k + 1] !== "<") throw new ParseError("here-documents are not supported");
				op = "<<<";
				k += 2;
			} else if (src[k] === ">" || src[k] === "&" || src[k] === "|") {
				op += src[k++];
			} else if (oc === "<" && src[k] === ">") {
				op += src[k++];
			}
			while (src[k] === " " || src[k] === "\t") k++;
			if (k >= n || /[\s;|&<>()]/.test(src[k])) throw new ParseError("redirect without a target");
			const { word, next } = readWord(k);
			i = next;
			const isDup = op.endsWith("&") && /^(\d+|-)$/.test(word.text) && !word.dyn;
			const writes = op.startsWith(">") || op === "<>";
			if (writes && !isDup) cur.redirects.push({ op, target: word });
			continue;
		}
		const { word, next } = readWord(i);
		cur.words.push(word);
		i = next;
	}
	flush();
	return { segments, subs };
}

// ── Rules ───────────────────────────────────────────────────────────────────

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const HARMLESS_WRAPPERS = new Set([
	"if", "then", "else", "elif", "do", "while", "until", "!", "{", "time", "nohup", "exec", "command",
	"builtin", "setsid", "busybox", "env", "nice", "ionice", "timeout", "stdbuf",
]);
const ALWAYS_BLOCKED: Record<string, string> = {
	rm: "deletes files", rmdir: "deletes directories", unlink: "deletes files", shred: "destroys files",
	mv: "moves/overwrites files", dd: "writes raw data", truncate: "truncates files", cp: "writes files",
	touch: "creates or touches files", ln: "creates links", mkfifo: "creates files", install: "writes files", rsync: "writes files", scp: "copies files", wipefs: "destroys filesystems",
	chmod: "changes permissions", chown: "changes ownership", chgrp: "changes ownership",
	setfacl: "changes ACLs", kill: "kills processes", pkill: "kills processes", killall: "kills processes",
	reboot: "reboots the machine", shutdown: "shuts the machine down", halt: "halts the machine",
	poweroff: "powers the machine off", init: "changes runlevel", telinit: "changes runlevel",
	useradd: "changes users", userdel: "changes users", usermod: "changes users", passwd: "changes passwords",
	groupadd: "changes groups", groupdel: "changes groups", groupmod: "changes groups",
	adduser: "changes users", deluser: "changes users", chpasswd: "changes passwords",
	umount: "unmounts filesystems", swapon: "changes swap", swapoff: "changes swap",
	fdisk: "edits partitions", parted: "edits partitions", mkswap: "formats swap",
	vi: "edits files", vim: "edits files", nano: "edits files", ed: "edits files", emacs: "edits files",
};

function clusterHas(arg: string, letters: string, argTaking = ""): boolean {
	if (!/^-[A-Za-z0-9]/.test(arg)) return false;
	for (const ch of arg.slice(1)) {
		if (letters.includes(ch)) return true;
		if (argTaking.includes(ch)) return false;
	}
	return false;
}

/** Drop leading options (and the values of `argOpts`); returns the remaining words. */
function skipOptions(args: Word[], argOpts: string[] = []): Word[] {
	let k = 0;
	while (k < args.length) {
		const t = args[k].text;
		if (t === "--") {
			k++;
			break;
		}
		if (!t.startsWith("-") || t === "-") break;
		k += argOpts.includes(t) ? 2 : 1;
	}
	return args.slice(k);
}

function checkString(src: string, ctx: Ctx): void {
	if (ctx.depth > MAX_DEPTH) throw new ParseError("nesting too deep");
	const { segments, subs } = parse(src);
	for (const s of subs) checkString(s, { ...ctx, depth: ctx.depth + 1 });
	for (const seg of segments) {
		for (const r of seg.redirects) checkRedirect(r, seg, ctx);
		checkWords(seg.words, ctx);
	}
}

function shown(words: Word[]): string {
	const s = words.map((w) => w.text).join(" ");
	return s.length > 120 ? `${s.slice(0, 117)}...` : s;
}

function block(what: string, words: Word[], ctx: Ctx): never {
	throw new GuardBlock(
		`Blocked by guarded_bash: ${what}${ctx.remote ? " (in a remote/ssh command)" : ""}. ` +
			`Command: ${shown(words)}. This agent is read-only: write scratch files under /tmp, or report what you need to the orchestrator; ` +
			`do not retry a variant of this command.`,
	);
}

function checkRedirect(r: Redirect, seg: Segment, ctx: Ctx): void {
	const t = r.target.text;
	if (!r.target.dyn) {
		if (t === "/dev/null" || t === "/dev/stderr" || t === "/dev/stdout") return;
		if (!ctx.remote && t.startsWith("/tmp/") && !t.split("/").includes("..")) return;
	}
	const hint = ctx.remote ? "remote redirects may only go to /dev/null" : "redirects may only go to /dev/null or /tmp/";
	block(`output redirect \`${r.op} ${t}\` writes a file (${hint})`, seg.words, ctx);
}

function checkWords(all: Word[], ctx: Ctx): void {
	let words = all;
	while (words.length && ASSIGNMENT.test(words[0].text)) words = words.slice(1);
	if (!words.length) return;
	const head = words[0];
	if (head.dyn) block("a command whose name is built by expansion cannot be checked", words, ctx);
	const name = head.text.split("/").pop() ?? head.text;
	const args = words.slice(1);
	const argText = args.map((a) => a.text);
	const anyArg = (...vs: string[]) => argText.some((a) => vs.includes(a));
	const deeper: Ctx = { ...ctx, depth: ctx.depth + 1 };
	const deny = (why: string): never => block(`\`${name}\` ${why}`, words, ctx);

	if (ALWAYS_BLOCKED[name]) deny(ALWAYS_BLOCKED[name]);
	if (name.startsWith("mkfs")) deny("creates filesystems");
	if (name === "mount" && args.length) deny("mounts filesystems");

	if (HARMLESS_WRAPPERS.has(name)) {
		let rest: Word[];
		if (name === "env") rest = skipOptions(args, ["-u", "-C", "-S"]);
		else if (name === "nice" || name === "ionice") rest = skipOptions(args, ["-n", "-c", "-p"]);
		else if (name === "timeout") rest = skipOptions(args, ["-s", "-k", "--signal", "--kill-after"]).slice(1);
		else if (name === "stdbuf") rest = skipOptions(args);
		else if (name === "command") rest = skipOptions(args);
		else rest = args;
		checkWords(rest, deeper);
		return;
	}

	switch (name) {
		case "eval":
			checkString(argText.join(" "), deeper);
			return;
		case "sudo":
		case "doas": {
			const rest = skipOptions(args, ["-u", "-g", "-C", "-h", "-p", "-r", "-t", "-U", "-D", "-R", "-T"]);
			if (!rest.length) return deny("without a command opens a privileged shell");
			checkWords(rest, deeper);
			return;
		}
		case "su": {
			const idx = argText.findIndex((a) => a === "-c" || a === "--command" || a.startsWith("--command="));
			if (idx < 0) return deny("without -c opens an interactive shell");
			const a = argText[idx];
			const cmd = a.startsWith("--command=") ? a.slice("--command=".length) : argText[idx + 1];
			if (cmd === undefined) return deny("-c has no command");
			checkString(cmd, deeper);
			return;
		}
		case "ssh": {
			if (argText.some((a) => /proxycommand|localcommand/i.test(a))) deny("-o ProxyCommand/LocalCommand runs local commands");
			let k = 0;
			while (k < args.length) {
				const t = argText[k];
				if (t === "--") {
					k++;
					break;
				}
				if (!t.startsWith("-") || t === "-") break;
				k++;
				for (let c = 1; c < t.length; c++) {
					if ("bcDEeFIiJLlmOopQRSWw".includes(t[c])) {
						if (c === t.length - 1) k++;
						break;
					}
				}
			}
			const rest = args.slice(k + 1);
			if (k >= args.length) deny("needs a host");
			if (!rest.length) deny("without a remote command opens an interactive shell");
			checkString(rest.map((w) => w.text).join(" "), { remote: true, depth: ctx.depth + 1 });
			return;
		}
		case "xargs": {
			const rest = skipOptions(args, ["-I", "-n", "-P", "-d", "-L", "-s", "-E", "-a", "-l"]);
			if (rest.length) checkWords(rest, deeper);
			return;
		}
		case "find": {
			for (let k = 0; k < args.length; k++) {
				const t = argText[k];
				if (t === "-delete") deny("-delete removes files");
				if (/^-(fprint|fprint0|fprintf|fls)$/.test(t)) deny(`${t} writes files`);
				if (/^-(exec|execdir|ok|okdir)$/.test(t)) {
					let e = k + 1;
					while (e < args.length && argText[e] !== ";" && argText[e] !== "+") e++;
					checkWords(args.slice(k + 1, e), deeper);
					k = e;
				}
			}
			return;
		}
		case "sed":
			if (argText.some((a) => a.startsWith("--in-place") || clusterHas(a, "i", "efl"))) deny("-i edits files in place");
			return;
		case "perl":
			if (argText.some((a) => clusterHas(a, "i", "eEMmIdDxXVC"))) deny("-i edits files in place");
			return;
		case "awk":
		case "gawk":
			if (argText.some((a, k) => (a === "-i" && argText[k + 1] === "inplace") || a === "-iinplace")) deny("inplace edits files");
			return;
		case "tee":
			if (argText.some((a) => !a.startsWith("-") && a !== "/dev/null")) deny("writes files (only /dev/null is allowed)");
			return;
		case "ln":
			if (argText.some((a) => a === "--force" || clusterHas(a, "f"))) deny("-f overwrites existing paths");
			return;
		case "bash": case "sh": case "zsh": case "dash": case "ksh": case "ash": {
			let cmd: string | undefined;
			for (let k = 0; k < args.length; k++) {
				const t = argText[k];
				if (t === "-o" || t === "+o" || t === "-O" || t === "+O") k++;
				else if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t)) {
					cmd = argText.slice(k + 1).find((a) => !a.startsWith("-"));
					break;
				} else if (!t.startsWith("-")) break;
			}
			if (cmd === undefined) deny("without -c reads commands from stdin or a file");
			else checkString(cmd, deeper);
			return;
		}
		case "systemctl":
		case "service":
		case "rc-service":
			if (anyArg("start", "stop", "restart", "reload", "enable", "disable", "mask", "unmask", "daemon-reload", "daemon-reexec", "kill", "try-restart", "reload-or-restart", "force-reload", "isolate", "set-property", "edit", "revert", "link", "reset-failed", "poweroff", "reboot", "halt", "suspend", "preset"))
				deny("changes service state (only status/show/is-*/list-* are allowed)");
			return;
		case "journalctl":
			if (argText.some((a) => /^--(vacuum|rotate|flush|sync|relinquish|smart-relinquish|setup-keys|update-catalog)/.test(a))) deny("modifies the journal");
			return;
		case "apt": case "apt-get": case "aptitude": case "dpkg": case "yum": case "dnf": case "rpm": case "apk":
			if (anyArg("install", "remove", "purge", "autoremove", "upgrade", "full-upgrade", "dist-upgrade", "reinstall", "erase", "update", "clean", "autoclean", "add", "del", "-i", "-r", "-P", "-e", "-U", "--install", "--remove", "--purge", "--configure", "--erase"))
				deny("changes installed packages");
			return;
		case "npm": case "pnpm": case "yarn": case "pip": case "pip3": case "pipx": case "gem": case "cargo":
			if (anyArg("install", "i", "ci", "add", "uninstall", "remove", "rm", "un", "update", "upgrade", "publish", "link"))
				deny("installs or removes packages");
			return;
		case "crontab":
			if (!anyArg("-l") || anyArg("-r", "-e", "-i")) deny("modifies crontabs (only -l is allowed)");
			return;
		case "iptables": case "ip6tables": case "iptables-restore": case "ip6tables-restore":
			if (name.endsWith("restore") || argText.some((a) => /^-[AIDRFXPNZE]$|^--(append|insert|delete|replace|flush|delete-chain|policy|new-chain|zero|rename-chain)/.test(a)))
				deny("changes firewall rules");
			return;
		case "nft":
			if (anyArg("add", "delete", "flush", "insert", "replace", "create", "destroy", "rename", "reset", "-f", "--file")) deny("changes firewall rules");
			return;
		case "ufw":
			if (!anyArg("status", "show", "version")) deny("changes firewall rules (only status/show is allowed)");
			return;
		case "sysctl":
			if (anyArg("-w", "--write", "-p", "--load", "--system") || argText.some((a) => a.includes("="))) deny("changes kernel parameters");
			return;
		case "docker":
		case "podman":
			if (anyArg("rm", "rmi", "stop", "kill", "restart", "start", "run", "exec", "prune", "cp", "build", "push", "pull", "create", "update", "pause", "unpause", "down", "up", "commit", "load", "import", "rename", "login"))
				deny("changes containers/images (only ps/logs/inspect/stats-style reads are allowed)");
			return;
		case "git": {
			let sub: string | undefined;
			for (let k = 0; k < args.length; k++) {
				const t = argText[k];
				if (["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(t)) k++;
				else if (!t.startsWith("-")) {
					sub = t;
					break;
				}
			}
			const rest = sub === undefined ? [] : argText.slice(argText.indexOf(sub) + 1);
			const bad = ["commit", "push", "reset", "checkout", "clean", "rebase", "merge", "cherry-pick", "revert", "pull", "restore", "switch", "rm", "mv", "apply", "am", "gc", "prune", "init", "fetch", "add", "bisect", "filter-branch"];
			if (sub && bad.includes(sub)) deny(`git ${sub} changes the repository (only log/show/diff/status-style reads are allowed)`);
			// Researchers read repos via a shallow clone into scratch space: allow it
			// locally, into an explicit /tmp/ destination only.
			if (sub === "clone") {
				if (ctx.remote) deny("git clone writes files on the host");
				const withValue = ["--depth", "--branch", "-b", "--origin", "-o", "--config", "-c", "--reference", "--separate-git-dir", "--shallow-since", "--shallow-exclude", "--filter", "-j", "--jobs", "--template", "-u", "--upload-pack"];
				const positional: string[] = [];
				for (let k = 0; k < rest.length; k++) {
					if (withValue.includes(rest[k])) k++;
					else if (!rest[k].startsWith("-")) positional.push(rest[k]);
				}
				const dest = positional[1];
				if (!dest || !dest.startsWith("/tmp/") || dest.split("/").includes("..")) deny("git clone is only allowed into an explicit /tmp/ destination");
			}
			if (sub === "stash" && !["list", "show"].includes(rest[0] ?? "")) deny("git stash changes the repository");
			if (sub === "branch" && rest.some((a) => /^(-d|-D|-m|-M|-c|-C|-f|-u|--delete|--move|--copy|--force|--set-upstream-to|--unset-upstream|--edit-description)/.test(a))) deny("git branch changes branches");
			if (sub === "tag" && rest.some((a) => /^(-d|-f|-a|-s|-m|--delete|--force|--annotate|--sign)/.test(a))) deny("git tag changes tags");
			if (sub === "config" && !rest.some((a) => /^(--get|--list|-l|--get-all|--get-regexp)/.test(a))) deny("git config writes config");
			if (sub === "remote" && rest[0] && !["-v", "show", "get-url"].includes(rest[0])) deny("git remote changes remotes");
			if (rest.some((a) => a.startsWith("--output"))) deny("--output writes a file");
			return;
		}
		case "curl": {
			const bad = (why: string): never => deny(why);
			const method = (m: string | undefined) => {
				if (m !== undefined && !/^(GET|HEAD)$/i.test(m)) bad(`-X ${m} is not a read (only GET/HEAD)`);
			};
			for (let k = 0; k < args.length; k++) {
				const t = argText[k];
				if (t.startsWith("--")) {
					const eq = t.indexOf("=");
					const opt = eq < 0 ? t : t.slice(0, eq);
					const val = eq < 0 ? argText[k + 1] : t.slice(eq + 1);
					if (opt === "--request") method(val);
					else if (opt === "--output" || opt === "--dump-header") {
						if (val !== "/dev/null" && !(opt === "--dump-header" && val === "-")) bad(`${opt} writes a file`);
					} else if (/^--(remote-name|upload-file|data|form|json|cookie-jar|create-dirs|trace|libcurl|output-dir)/.test(opt)) bad(`${opt} writes files or sends a body`);
				} else if (t.startsWith("-") && t.length > 1) {
					for (let c = 1; c < t.length; c++) {
						const ch = t[c];
						const rest = t.slice(c + 1) || argText[k + 1];
						if (ch === "O" || ch === "T" || ch === "d" || ch === "F" || ch === "c") bad(`-${ch} writes files or sends a body`);
						if (ch === "o" || ch === "D") {
							if (rest !== "/dev/null" && !(ch === "D" && rest === "-")) bad(`-${ch} writes a file`);
						}
						if (ch === "X") method(rest);
						if ("AbCeEHKmPQrtuUwxXyYzoD".includes(ch)) {
							if (c === t.length - 1) k++;
							break;
						}
					}
				}
			}
			return;
		}
		case "wget": {
			let toStdout = false;
			for (let k = 0; k < args.length; k++) {
				const t = argText[k];
				if (t === "--spider") toStdout = true;
				else if (t.startsWith("--output-document") || t.startsWith("--post") || t.startsWith("--body") || t.startsWith("--method") || t.startsWith("--output-file") || t.startsWith("--directory-prefix")) {
					const val = t.includes("=") ? t.slice(t.indexOf("=") + 1) : argText[k + 1];
					if (t.startsWith("--output-document") && val === "-") toStdout = true;
					else if (t.startsWith("--method") && /^(GET|HEAD)$/i.test(val ?? "")) continue;
					else deny(`${t.split("=")[0]} writes files or sends a body`);
				} else if (/^-[A-Za-z]/.test(t) && !t.startsWith("--")) {
					for (let c = 1; c < t.length; c++) {
						const ch = t[c];
						const rest = t.slice(c + 1) || argText[k + 1];
						if (ch === "O") {
							if (rest === "-") toStdout = true;
							else deny("-O writes a file (use -O -)");
						}
						if (ch === "o" || ch === "a" || ch === "P" || ch === "i") deny(`-${ch} writes or reads files`);
						if ("OoaPiTtwUeBQ".includes(ch)) {
							if (c === t.length - 1) k++;
							break;
						}
					}
				}
			}
			if (!toStdout) deny("saves to a file by default (use -O - or --spider)");
			return;
		}
		default:
			if ((name === "python" || name.startsWith("python3")) && argText.includes("-m") && /^pip/.test(argText[argText.indexOf("-m") + 1] ?? ""))
				checkWords([{ text: "pip", dyn: false }, ...args.slice(argText.indexOf("-m") + 2)], deeper);
	}
}

/**
 * Returns a human-readable block reason for a read-only agent, or null if the
 * command may run.
 */
export function checkReadOnlyCommand(command: string, cwd: string = process.cwd()): string | null {
	const hard = hardBlock(command, "guarded_bash", cwd);
	if (hard) return hard;
	const { stripped, bodies } = splitHeredocs(command);
	if (/\b(?:bash|sh|zsh|dash|ksh|ash)\b[^;&|\n]*<</.test(command) || /\|[ \t]*(?:\S*\/)?(?:bash|sh|zsh|dash|ksh|ash)(?=[\s;&|)]|$)/.test(command))
		return "Blocked by guarded_bash: feeding a script to a shell through a heredoc, here-string or pipe is not allowed for a read-only agent. Write scratch files under /tmp only, or report what you need to the orchestrator; do not retry a variant of this command.";
	for (const b of bodies) {
		const cmd = heredocCommand(b.header);
		const interp = /^(?:python[\d.]*|node|perl|ruby)$/.test(cmd);
		if (!interp && cmd !== "cat" && !(cmd === "sqlite3" && /(?:^|\s)-readonly\b/.test(b.header)))
			return "Blocked by guarded_bash: a heredoc may only feed cat (to /tmp or stdout), python, node, perl or ruby (scripts that do not write outside /tmp), or sqlite3 -readonly. Write scratch files under /tmp only, or report what you need to the orchestrator; do not retry a variant of this command.";
		if (interp && INTERPRETER_WRITE.test(b.body))
			return "Blocked by guarded_bash: this script writes or deletes files. A read-only agent writes under /tmp only (use open('/tmp/...')); report anything else to the orchestrator. Do not retry a variant of this command.";
	}
	try {
		checkString(stripped, { remote: false, depth: 0 });
		return null;
	} catch (e) {
		if (e instanceof GuardBlock) return e.message;
		if (e instanceof ParseError) return null; // unparseable: only the hard blocks above apply
		throw e;
	}
}

const HEREDOC_SKIP = /^(?:[A-Za-z_]\w*=.*|do|then|else|if|while|until|!|\{|time|env|exec|command|nohup)$/;
/** The command a heredoc feeds: the first real word of the last simple command before `<<`. */
function heredocCommand(header: string): string {
	const before = header.slice(0, header.indexOf("<<"));
	const last = before.split(/[;&|]/).pop() ?? "";
	const word = last.trim().split(/\s+/).find((w) => w && !HEREDOC_SKIP.test(w)) ?? "";
	return word.split("/").pop() ?? word;
}

/**
 * Write or delete calls in an interpreter script. A heuristic, not a barrier: `open('/tmp/...', 'w')` is exempt (scratch
 * space); everything else that writes, deletes, runs a process or creates a directory is refused for a read-only agent.
 */
const INTERPRETER_WRITE = /open\((?!\s*['"]\/tmp\/)[^)]*,\s*(?:mode\s*=\s*)?['"][rbt]*[wax+][rwxabt+]*['"]|write_text|write_bytes|os\.remove|os\.unlink|shutil\.|unlinkSync|writeFileSync|rmSync|appendFileSync|os\.(?:system|popen|rename|replace|mkdir|makedirs|rmdir)|subprocess|rmtree|child_process|writeFile\b|mkdirSync|renameSync|createWriteStream/;

/** Drop heredoc bodies (and the `<<WORD` operator) so the rest of the line is still checked; bodies get the hard-block regexes only. */
function splitHeredocs(src: string): { stripped: string; bodies: Array<{ header: string; body: string }> } {
	const lines = src.split("\n");
	const out: string[] = [];
	const bodies: Array<{ header: string; body: string }> = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const m = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(line);
		if (!m || /<<</.test(line)) { out.push(line); continue; }
		const delim = m[2]!;
		let end = i + 1;
		while (end < lines.length && lines[end]!.trim() !== delim) end++;
		if (end >= lines.length) { out.push(line); continue; } // no terminator: keep the lines
		out.push(line.replace(/<<-?\s*(['"]?)[A-Za-z_]\w*\1/, ""));
		bodies.push({ header: line, body: lines.slice(i + 1, end).join("\n") });
		i = end;
	}
	return { stripped: out.join("\n"), bodies };
}

// ── Hard blocks (workers and read-only agents) ──────────────────────────────

/**
 * Plain word-boundary regexes over the whole command text, heredoc bodies and substitutions included. No shell parsing:
 * a match anywhere blocks, nothing else is refused. Each entry says what was blocked and what to do instead.
 */
/** `git` followed only by global options that are safe to skip, then the subcommand word. */
const PRE = String.raw`\bgit(?:[ \t]+(?:--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)[ \t]+\S+|--[\w-]+(?:=\S+)?|-[pP]|-C[ \t]+\S+))*[ \t]+`;
const END = String.raw`(?![-\w])`;
const SHARED = "branches and tags are shared by every worktree; create a branch with plain `git branch <name>` and leave tags and ref rewrites to the orchestrator";
/** A test runner at command position (after `;`, `&&`, `|`, `(` or a line start, optional VAR=x prefixes), never a word in a path or grep pattern. */
const CMD_POS = String.raw`(?:^|[;&|(\n\x60])[ \t]*(?:[A-Za-z_]\w*=\S*[ \t]+)*`;
const DIRECT_TEST_RUN = new RegExp(
	[
		String.raw`(?:pnpm|npm)(?:[ \t]+(?:-r|--recursive|run|--filter[ \t]+\S+|-F[ \t]+\S+|-C[ \t]+\S+|--dir[ \t]+\S+|-w[ \t]+\S+|--workspace=\S+))*[ \t]+test(?![\w:-])`,
		String.raw`(?:npx[ \t]+|pnpm[ \t]+(?:exec[ \t]+)?)?(?:\S*/)?vitest(?![\w.-])`,
		String.raw`node[ \t]+(?:--[\w-]+[ \t]+)*--test(?!\w)`,
		String.raw`(?:npx[ \t]+|pnpm[ \t]+(?:exec[ \t]+)?)?(?:\S*/)?turbo[ \t]+run[ \t]+test(?![\w:-])`,
		String.raw`node[ \t]+(?:\S*/)?scripts/turbo\.mjs[ \t]+run[ \t]+test(?![\w:-])`,
	].map((r) => `${CMD_POS}${r}`).join("|"),
);
const HARD_BLOCKS: Array<{ re: RegExp; what: string; instead: string }> = [
	{ re: new RegExp(`${PRE}(push|merge|fetch|pull)${END}`), what: "git push, merge, fetch and pull", instead: "pushing and merging are done by the orchestrator; report the branch" },
	{ re: new RegExp(`${PRE}stash[ \\t]+(drop|clear|pop)${END}`), what: "git stash drop, clear and pop", instead: "refs/stash is shared by every worktree; use `git stash list|show|apply|push`, or commit instead" },
	{ re: new RegExp(`${PRE}commit\\b[^;&|\\n]*--amend`), what: "git commit --amend", instead: "use `git commit --fixup <sha>` and autosquash" },
	{ re: new RegExp(`${PRE}remote[ \\t]+(add|remove|rm|rename|set-url|set-head|set-branches|prune|update)${END}`), what: "git remote writes", instead: "remotes are managed by the orchestrator; report what you need" },
	{ re: new RegExp(`${PRE}worktree[ \\t]+(add|remove|move|prune|lock|unlock|repair)${END}`), what: "git worktree add/remove", instead: "worktrees are created and removed by the orchestrator" },
	{
		re: new RegExp(
			[
				`${PRE}(update-ref|filter-branch|filter-repo|replace|symbolic-ref|gc|prune)${END}`,
				`${PRE}reflog[ \\t]+(expire|delete)${END}`,
				`${PRE}branch\\b[^;&|\\n]*[ \\t](-[A-Za-z]*[dDfmMcCut][A-Za-z]*|--delete|--force|--move|--copy|--set-upstream-to|--edit-description|--track)${END}`,
				`${PRE}tag\\b[^;&|\\n]*[ \\t](-[A-Za-z]*[dfams][A-Za-z]*|--delete|--force|--annotate|--message|--sign)${END}`,
				`${PRE}tag[ \\t]+[^-\\s;&|)]`,
				`${PRE}checkout\\b[^;&|\\n]*[ \\t]-B${END}`,
				`${PRE}switch\\b[^;&|\\n]*[ \\t](-C|--force-create)${END}`,
			].join("|"),
		),
		what: "git commands that change shared branches, tags or refs",
		instead: SHARED,
	},
	{
		re: /\bgit\b[^;&|\n]*?[ \t](?:-C|--git-dir|--work-tree)(?:=|[ \t]+)["']?(?:[/~$]|[^\s;&|]*\.\.)/,
		what: "git -C/--git-dir/--work-tree pointing outside the worktree",
		instead: "stay in your worktree; a relative `git -C sub/dir` is fine",
	},
	{
		re: /(?<!\w)(?:GIT_(?:DIR|WORK_TREE|INDEX_FILE|SSH_COMMAND|CONFIG\w*))=/,
		what: "setting GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_CONFIG* or GIT_SSH_COMMAND",
		instead: "run git in your worktree with its normal environment",
	},
	{ re: new RegExp(`${PRE}-c(?:[ \\t]|[\\w.-]+=)`), what: "git -c", instead: "configuration is fixed; report what you need to the orchestrator" },
	{ re: /(?<![\w-])tsx\b[^;&|\n]*--test\b|(?:^|[;&|(\n`]|(?<![\w./-])(?:bash|sh|zsh|source|\.))[ \t]*(?:\S*\/)?scripts\/test\.sh\b/, what: "running the console tests with tsx --test or scripts/test.sh", instead: "use `wolfpack run test -- run apps/console/tests/<file>` (named files only)" },
	{ re: DIRECT_TEST_RUN, what: "running tests directly (pnpm/npm test, vitest, node --test, turbo run test)", instead: "use `node packages/cli/dist/bin/wolfpack.js run test -- run <files>` (or `-- related <files>`): it queues, caps CPU and caches" },
	{ re: /(?:^|[\s;&|(`/"'])gh(?=[\s;&|)]|$)/, what: "`gh`", instead: "GitHub (PRs, CI, issues) is handled by the orchestrator; report what you need" },
	{
		re: /(?:~|\$HOME|\$\{HOME\}|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/\.wolfpack\b|LaunchAgents|\blaunchctl\b/,
		what: "~/.wolfpack, ~/Library/LaunchAgents and launchctl",
		instead: "use `wolfpack run test` and the repo files; report to the orchestrator if you need host state",
	},
	{ re: /(?<![\w.-])(ssh|scp|sftp)(?=[\s;&|)]|$)/, what: "ssh, scp and sftp", instead: "remote hosts are reached by the orchestrator; report what you need" },
	{ re: /(?<![\w-])sudo(?=\s)/, what: "`sudo`", instead: "run without elevated rights or report to the orchestrator" },
];

/** Killing a process on 3230 or starting a server there (the owner's preview); heredoc bodies are file contents and not checked. */
const PORT_3230 = /\b(?:kill|pkill|killall|lsof|fuser)\b[^\n]*\b3230\b|\bPORT=3230\b|(?:--port|-p)[= ]3230\b/;

/** Any `git config` that is not a read writes a config file every worktree shares (aliases, core.hooksPath). */
function gitConfigWrite(src: string): boolean {
	const re = new RegExp(`${PRE}config\\b([^;&|\\n]*)`, "g");
	for (let m = re.exec(src); m; m = re.exec(src)) {
		const t = (m[1] ?? "").trim().split(/\s+/).filter(Boolean);
		if (t.some((a) => /^(--get|--get-all|--get-regexp|--list|-l|--show-origin)$/.test(a))) continue;
		if (t.length === 1 && !t[0]!.startsWith("-")) continue;
		return true;
	}
	return false;
}

/** Only a rebase of the own branch is allowed: `rebase <ref>`, `rebase -i --autosquash <base>`, `--abort`, `--continue`, `--skip`. */
function gitRebaseBad(src: string): boolean {
	const re = new RegExp(`${PRE}rebase\\b([^;&|\\n]*)`, "g");
	for (let m = re.exec(src); m; m = re.exec(src)) {
		const t = (m[1] ?? "").trim().split(/\s+/).filter(Boolean);
		if (t.length === 1 && ["--abort", "--continue", "--skip", "--autosquash"].includes(t[0]!)) continue;
		const flags = t.filter((a) => a.startsWith("-"));
		const pos = t.filter((a) => !a.startsWith("-"));
		if (flags.length === 0 && pos.length === 1) continue;
		if (flags.includes("--autosquash") && flags.every((a) => a === "-i" || a === "--interactive" || a === "--autosquash") && pos.length <= 1) continue;
		return true;
	}
	return false;
}

/** rm of a path that is not relative-inside-the-worktree, under `cwd`, `$PWD` or /tmp. */
function rmRecursiveOutside(src: string, cwd: string): boolean {
	const re = /(?<![\w-])rm\s+([^;&|\n]*)/g;
	for (let m = re.exec(src); m; m = re.exec(src)) {
		const t = (m[1] ?? "").split(/\s+/).filter(Boolean);
		for (const a0 of t.filter((a) => !a.startsWith("-"))) {
			const a = a0.replace(/^["']|["']$/g, "");
			if (a.split("/").includes("..")) return true;
			const tmp = /^(\/private)?\/tmp\//.test(a);
			const inside = /^\$(\{PWD\}|PWD)\//.test(a) || (cwd.length > 1 && a.startsWith(`${cwd}/`));
			if (/^[/~$]/.test(a) && !tmp && !inside) return true;
		}
	}
	return false;
}

function hardBlock(src: string, who: string, cwd: string): string | null {
	const msg = (what: string, instead: string) => `Blocked by ${who}: ${what} is not allowed here. Instead: ${instead}. Do not retry a variant of this command.`;
	for (const h of HARD_BLOCKS) if (h.re.test(src)) return msg(h.what, h.instead);
	if (PORT_3230.test(splitHeredocs(src).stripped)) return msg("killing or binding port 3230 (the owner's preview)", "use `wolfpack preview slot get <worktree>` for your own port");
	if (gitConfigWrite(src)) return msg("git config writes (aliases and hooks are shared by every worktree)", "only reads are allowed: `git config --get <key>`, `--list`, `--show-origin`, `git config <key>`");
	if (gitRebaseBad(src)) return msg("this git rebase form", "only `git rebase <ref>`, `git rebase -i --autosquash <base>`, `--abort`, `--continue` and `--skip` are allowed");
	if (rmRecursiveOutside(src, cwd)) return msg("rm outside the worktree and /tmp", "delete with a relative path inside your worktree, or under /tmp");
	return null;
}

/**
 * The lockdown for a worker's or other writing subagent's `bash`: a block reason, or null. Only the hard-block list
 * applies (see HARD_BLOCKS); shell syntax (heredocs, loops, substitutions) is never refused. This steers a cooperative
 * worker; it is NOT a hard barrier: an interpreter can still run git. The harness environment hardening is the second layer.
 * `cwd` (default: the process's) is where `rm -r <absolute path>` is allowed.
 */
export function checkWorkerCommand(command: string, cwd: string = process.cwd()): string | null {
	return hardBlock(command, "bash", cwd);
}

// ── Routing test runs through `wolfpack run test` ───────────────────────────────

/**
 * Packages whose `test` script is `vitest run … packages/<name>/src`: `pnpm --filter @wolfpack/<name> test` becomes
 * `wolfpack run test -- run packages/<name>`. The console (a `tsx --test` suite) is routed the same way to `wolfpack run test -- run apps/console`, which refuses an agent's
 * whole-suite run (CI runs it) and runs named files with tsx; anything unlisted is left alone.
 */
const VITEST_PACKAGES = new Set([
	"memory", "workerd", "kb", "hubd", "agents", "agent", "protocol", "cli", "workspaces", "harness", "work-server", "engine", "client",
]);

const ROUTE_NOTE = "echo '[wolfpack] test run routed through the test queue (wolfpack run test)' >&2; ";

/** Split at top-level `&&`, `||`, `;`, `|`, `&` and newlines; undefined when the text has structure it does not take apart. */
function splitSegments(src: string): Array<{ text: string; sep: string }> | undefined {
	const out: Array<{ text: string; sep: string }> = [];
	let cur = "";
	const push = (sep: string) => {
		out.push({ text: cur, sep });
		cur = "";
	};
	for (let i = 0; i < src.length; i++) {
		const c = src[i];
		if (c === "\\") return undefined;
		if (c === "'") {
			const end = src.indexOf("'", i + 1);
			if (end < 0) return undefined;
			cur += src.slice(i, end + 1);
			i = end;
		} else if (c === '"') {
			let j = i + 1;
			while (j < src.length && src[j] !== '"') {
				if (src[j] === "\\" || src[j] === "`" || (src[j] === "$" && src[j + 1] === "(")) return undefined;
				j++;
			}
			if (j >= src.length) return undefined;
			cur += src.slice(i, j + 1);
			i = j;
		} else if (c === "`" || c === "(" || c === ")" || (c === "$" && src[i + 1] === "(")) return undefined;
		else if (c === "<" && src[i + 1] === "<") return undefined;
		else if (c === "#" && (cur === "" || /\s$/.test(cur))) return undefined;
		else if ((c === "&" && src[i + 1] === "&") || (c === "|" && src[i + 1] === "|")) {
			push(c + c);
			i++;
		} else if (c === "&" && (cur.endsWith(">") || cur.endsWith("<") || src[i + 1] === ">")) cur += c;
		else if (c === ";" || c === "|" || c === "&" || c === "\n") push(c);
		else cur += c;
	}
	out.push({ text: cur, sep: "" });
	return out;
}

/** Shell words of one segment, raw (quotes kept); undefined on an unbalanced quote. */
function rawWords(s: string): string[] | undefined {
	const words: string[] = [];
	let cur = "";
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === " " || c === "\t") {
			if (cur) words.push(cur);
			cur = "";
		} else if (c === "'" || c === '"') {
			const end = s.indexOf(c, i + 1);
			if (end < 0) return undefined;
			cur += s.slice(i, end + 1);
			i = end;
		} else cur += c;
	}
	if (cur) words.push(cur);
	return words;
}

const REDIRECT_WORD = /^(\d*>>?|&>|\d*<)$/;
const REDIRECT_ATTACHED = /^(\d*>>?|&>|\d*<)\S/;

/** `wolfpack run test` arguments for the words after a vitest/test-script command; undefined when they cannot be routed. */
function routeArgs(words: string[]): string[] | undefined {
	const out: string[] = [];
	let first = true;
	for (let i = 0; i < words.length; i++) {
		const w = words[i]!;
		if (w === "--run") continue;
		if (w === "--" && first) continue; // `pnpm test -- run x`: the separator before the script's arguments
		if (/[$*?[]/.test(w.replace(/'[^']*'|"[^"]*"/g, ""))) return undefined;
		if (REDIRECT_WORD.test(w)) {
			if (words[i + 1] === undefined) return undefined;
			out.push(w, words[++i]!);
		} else if (REDIRECT_ATTACHED.test(w)) out.push(w);
		else if (w === "-t" || w === "--testNamePattern") {
			if (words[i + 1] === undefined) return undefined;
			out.push(w, words[++i]!);
		} else if (w === "--no-cache") out.push(w);
		else if (w.startsWith("-")) return undefined;
		else {
			if (first && /^(watch|dev|bench|init|list|typecheck|--)$/.test(w)) return undefined;
			out.push(w);
		}
		first = false;
	}
	return out;
}

function routeSegment(text: string, inConsole = false): { text: string; namesPath: boolean } | undefined {
	const m = /^(\s*)((?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)(.*)$/.exec(text);
	if (!m) return undefined;
	const [, lead, envs, rest] = m as unknown as [string, string, string, string];
	if (/\bWOLFPACK_TEST_BYPASS=/.test(envs)) return undefined;
	const words = rawWords(rest);
	if (!words?.length) return undefined;
	let used = 0;
	let pkgDir: string | undefined;
	const w = words;
	if (w[0] === "npx" && w[1] === "vitest") used = 2;
	else if (w[0] === "pnpm" && w[1] === "exec" && w[2] === "vitest") used = 3;
	else if (w[0] === "pnpm" && w[1] === "vitest") used = 2;
	else if (/(^|\/)vitest$/.test(w[0]!) && w[0] !== "npx") used = 1;
	// (bare `pnpm test` / `npm test` / `npm run test` are not routed: they run the suite of the directory they are run in,
	// and `wolfpack run test` without paths would run the whole repo's)
	else if (w[0] === "pnpm" && (w[1] === "--filter" || w[1] === "-F") && w[3] === "test") {
		const m2 = /^@wolfpack\/(.+)$/.exec(w[2]!);
		if (!m2 || !(VITEST_PACKAGES.has(m2[1]!) || m2[1] === "console")) return undefined;
		pkgDir = m2[1] === "console" ? "apps/console" : `packages/${m2[1]}`;
		used = 4;
	} else if (w[0] === "pnpm" && (w[1] === "-C" || w[1] === "--dir") && w[2] === "apps/console" && w[3] === "test") {
		pkgDir = "apps/console";
		used = 4;
	} else if (inConsole && ((w[0] === "pnpm" && w[1] === "test") || (w[0] === "npm" && w[1] === "test") || (w[0] === "npm" && w[1] === "run" && w[2] === "test"))) {
		// after `cd apps/console`, the bare test script is the console suite
		pkgDir = "apps/console";
		used = w[1] === "run" ? 3 : 2;
	} else if (w[0] === "npm" && w.length === 4 && w[1] === "test" && w[2] === "-w" && w[3] === "@wolfpack/console") {
		pkgDir = "apps/console";
		used = 4;
	} else if (w[0] === "npm" && w.length === 4 && w[1] === "run" && w[2] === "test" && w[3] === "--workspace=@wolfpack/console") {
		pkgDir = "apps/console";
		used = 4;
	} else return undefined;
	const args = routeArgs(w.slice(used));
	if (!args) return undefined;
	const tail = pkgDir ? ["run", pkgDir, ...args] : args;
	// "names a path": a --filter package, or a word that looks like one (contains `/` or ends in a file extension)
	const namesPath = Boolean(pkgDir) || args.some((a, i) => !a.startsWith("-") && args[i - 1] !== "-t" && args[i - 1] !== "--testNamePattern" && /\/|\.[A-Za-z0-9]+['"]?$/.test(a));
	return { text: `${lead}${envs}${["wolfpack", "run", "test", "--", ...tail].join(" ")}${/\s*$/.exec(text)![0]}`, namesPath };
}

/** A segment that changes the directory the following segments run in. */
const CHANGES_DIR = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:cd|pushd)(?:\s|$)/;

type SpawnResult = { status: number | null; error?: (Error & { code?: string }) | undefined };

/**
 * A support check that keeps only a definite answer: exit 0 is yes; a non-zero exit or ENOENT (no `wolfpack` on PATH) is
 * no. A timeout or any other spawn error says nothing about the install, so it counts as "not supported" for that call
 * only and is asked again next time. `spawn` is injectable for tests.
 */
export function makeSupportCheck(
	spawn: (cmd: string, args: string[], opts: { stdio: "ignore"; timeout: number }) => SpawnResult = spawnSync,
): () => boolean {
	let known: boolean | undefined;
	return () => {
		if (known !== undefined) return known;
		const r = spawn("wolfpack", ["run", "--help"], { stdio: "ignore", timeout: 15_000 });
		if (r.error) {
			if (r.error.code === "ENOENT") return (known = false);
			return false;
		}
		if (r.status === null) return false; // killed by a signal or the timeout: unknown
		return (known = r.status === 0);
	};
}

/** Whether the `wolfpack` on PATH can run `test` (an older install cannot): `wolfpack run --help` exits 0. */
export const wolfpackSupportsTest: () => boolean = makeSupportCheck();

/**
 * Agent shells (WOLFPACK_AGENT_RUN=1) must not start vitest themselves: a direct test run (`vitest`, `npx vitest`,
 * `pnpm exec vitest`, `pnpm vitest`, `pnpm --filter X test`) is rewritten to
 * `wolfpack run test -- …` with the same arguments, so it queues, is capped and is cached. Rewrites only, never blocks, and only
 * the test segment of a compound command; anything the scanner is unsure about (substitutions, subshells, heredocs,
 * comments, unknown flags, vitest subcommands) is returned unchanged. `WOLFPACK_TEST_BYPASS` (env or inline) is honoured.
 */
export function routeTestCommand(
	command: string,
	env: NodeJS.ProcessEnv = process.env,
	supported: () => boolean = wolfpackSupportsTest,
): { command: string; routed: boolean } {
	const same = { command, routed: false };
	if (env.WOLFPACK_AGENT_RUN !== "1" || env.WOLFPACK_TEST_BYPASS) return same;
	const segments = splitSegments(command);
	if (!segments) return same;
	let inConsole = false;
	const routes = segments.map((s) => {
		const r = routeSegment(s.text, inConsole);
		if (/^\s*cd\s+(\.\/)?apps\/console\/?\s*$/.test(s.text)) inConsole = true;
		else if (CHANGES_DIR.test(s.text)) inConsole = false;
		return r;
	});
	if (routes.every((r) => r === undefined)) return same;
	// After a cd/pushd, a test segment that names no path would run the whole repo instead of the directory's own suite.
	let cd = false;
	for (let i = 0; i < segments.length; i++) {
		if (routes[i] && cd && !routes[i]!.namesPath) return same;
		if (CHANGES_DIR.test(segments[i]!.text)) cd = true;
	}
	// Ask only when there is something to route, and leave the command alone when `wolfpack run test` would not run.
	if (!supported()) return same;
	const rebuilt = segments.map((s, i) => (routes[i]?.text ?? s.text) + s.sep);
	return { command: ROUTE_NOTE + rebuilt.join(""), routed: true };
}
