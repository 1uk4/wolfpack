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
