// A 5-field cron in words, shared by Loops and the Work page (systems may not import each other).
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (n: number) => String(n).padStart(2, "0");
const isNum = (s: string) => /^\d+$/.test(s);

/** A 5-field cron in words ("Weekdays 08:00"). Shapes it does not know come back as the raw cron. */
export function cronWords(cron: string): string {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return cron;
  const step = /^\*\/(\d+)$/.exec(min);
  if (step && hour === "*" && dow === "*") return `Every ${step[1]}m`;
  if (isNum(min) && dow === "*") {
    const hs = /^\*\/(\d+)$/.exec(hour);
    if (hour === "*") return min === "0" ? "Every hour" : cron;
    if (min !== "0" && (hs || /^\d+-\d+\/\d+$/.test(hour))) return cron;
    if (hs) return `Every ${hs[1]}h`;
    const range = /^(\d+)-(\d+)\/(\d+)$/.exec(hour);
    if (range) return `Every ${range[3]}h, ${pad(+range[1]!)}–${pad(+range[2]!)}`;
    if (isNum(hour)) return `Daily ${pad(+hour)}:${pad(+min)}`;
    return cron;
  }
  if (isNum(min) && isNum(hour)) {
    const at = `${pad(+hour)}:${pad(+min)}`;
    if (dow === "1-5") return `Weekdays ${at}`;
    if (isNum(dow) && +dow <= 7) return `${DAYS[+dow % 7]} ${at}`;
  }
  return cron;
}
