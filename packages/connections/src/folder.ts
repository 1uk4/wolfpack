/** Both throw synchronously if the folder could leave this computer. */
export interface ConnectionsFolder {
  path: string;
  keepHere(): undefined;
  assertKeptHere(): undefined;
}
