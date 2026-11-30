import { describe, it } from "node:test";
import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import plugin from "../eslint-rules/index.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
	languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

tester.run("icon-button-name", plugin.rules["icon-button-name"], {
	valid: [
		{ code: `import { X } from "lucide-react"; const a = <button aria-label="Close"><X /></button>;` },
		{ code: `import { X } from "lucide-react"; const a = <button title="Close"><X /></button>;` },
		{ code: `import { X } from "lucide-react"; const a = <button><X /> Close</button>;` },
		{ code: `import { X } from "lucide-react"; const a = <button><X /><span className="sr-only">Close</span></button>;` },
		{ code: `import { X } from "lucide-react"; const a = <button {...props}><X /></button>;` }, // a spread may carry the name
	],
	invalid: [
		{ code: `import { X } from "lucide-react"; const a = <button type="button"><X className="size-4" /></button>;`, errors: [{ messageId: "missing" }] },
		{ code: `import { X as Cross } from "lucide-react"; const a = <Button size="icon"><Cross /></Button>;`, errors: [{ messageId: "missing" }] },
		{ code: `const a = <button><svg viewBox="0 0 1 1" /></button>;`, errors: [{ messageId: "missing" }] },
		{ code: `import { X } from "lucide-react"; const a = <button aria-label=""><X /></button>;`, errors: [{ messageId: "missing" }] },
		{ code: `import { X } from "lucide-react"; const a = <button><span className="flex"><X /></span></button>;`, errors: [{ messageId: "missing" }] },
		{ code: `const a = <button><CloseIcon /></button>;`, errors: [{ messageId: "missing" }] },
	],
});

tester.run("small-tap-target", plugin.rules["small-tap-target"], {
	valid: [
		{ code: `const a = <button className="size-8 max-md:size-11">x</button>;` },
		{ code: `const a = <button className="size-6 hit-area">x</button>;` },
		{ code: `const a = <button className="relative size-9 before:absolute before:-inset-[5px]">x</button>;` },
		{ code: `const a = <button className="h-7 w-7 min-h-11 min-w-11">x</button>;` },
		{ code: `const a = <button className="h-7 w-full">x</button>;` },
		{ code: `const a = <button className="h-4.5 w-8 max-md:h-11 max-md:w-12">x</button>;` },
		{ code: `const a = <div className="size-6" />;` },
		{ code: `const a = <button className={cn("flex size-7", open && "max-md:size-11")}>x</button>;` },
		{ code: `const a = <Button size="icon" className="hit-area">x</Button>;` },
		{ code: `const a = <button className="size-6 hit-area-row">x</button>;` },
		{ code: "const a = <button className={`size-6 ${\"hit-area\"}`}>x</button>;" },
	],
	invalid: [
		{ code: `const a = <button className="size-7 rounded">x</button>;`, errors: [{ messageId: "small" }] },
		{ code: `const a = <a href="/x" className="h-6 w-6">x</a>;`, errors: [{ messageId: "small" }] },
		{ code: `const a = <div role="button" className="h-[30px] w-[30px]" />;`, errors: [{ messageId: "small" }] },
		{ code: `const a = <Button size="icon-xs" variant="ghost">x</Button>;`, errors: [{ messageId: "small" }] },
		{ code: `const a = <button className={cn("size-10", x && "p-1")}>x</button>;`, errors: [{ messageId: "small" }] },
		{ code: `const a = <button className="size-8 md:size-11">x</button>;`, errors: [{ messageId: "small" }] }, // desktop-only compensation leaves the phone short
		{ code: `const a = <button className="h-6 px-2">x</button>;`, errors: [{ messageId: "small" }] }, // short with no width compensation
		{ code: `const a = <button className="w-7 min-h-11">x</button>;`, errors: [{ messageId: "small" }] }, // min-h-11 alone with a small width
		{ code: `const a = <button className="size-7 before:absolute before:-inset-x-2">x</button>;`, errors: [{ messageId: "small" }] }, // a horizontal-only inset is one-sided
		{ code: `const a = <Link href="/x" className="size-7">x</Link>;`, errors: [{ messageId: "small" }] },
		{ code: `const a = <summary className="size-7">x</summary>;`, errors: [{ messageId: "small" }] },
		{ code: `const a = <button className={cn({ "size-6": open })}>x</button>;`, errors: [{ messageId: "small" }] },
		{ code: "const a = <button className={`flex size-6`}>x</button>;", errors: [{ messageId: "small" }] },
	],
});
