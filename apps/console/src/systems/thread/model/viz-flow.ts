/** TH-01.36: whether the stored viz choice must be cleared after the viewer's shown flag changed. Only a real open to closed transition clears it, never the closed state a reload starts in. */
export function clearVizChoice(prevShown: boolean, shown: boolean, choice: boolean): boolean {
  return choice && prevShown && !shown;
}
