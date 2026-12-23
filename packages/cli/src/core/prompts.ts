/**
 * Interactive prompts — minimal readline-based prompts
 */

import readline from "node:readline";

function createRl() {
  return readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
}

export async function prompt(question: string, defaultValue?: string): Promise<string> {
  const rl = createRl();
  const q = defaultValue ? `${question} [${defaultValue}]: ` : `${question}: `;
  return new Promise((resolve) => {
    rl.question(q, (answer) => {
      rl.close();
      resolve(answer.trim() || defaultValue || "");
    });
  });
}

/** Like prompt, but the typed text is not echoed (for API keys). */
export async function promptSecret(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const w = rl as unknown as { _writeToOutput: (s: string) => void };
  const orig = w._writeToOutput.bind(rl);
  w._writeToOutput = (s: string) => {
    if (s.includes(question)) orig(s);
  };
  return new Promise((resolve) => {
    rl.question(`${question}: `, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}
