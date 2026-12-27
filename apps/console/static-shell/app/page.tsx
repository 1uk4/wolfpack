"use client";
import { App } from "../../src/shared/app/app";
import { systems } from "../systems";

// One page: every route is a hash address (#/work), resolved inside the shell. No server route is needed.
export default function Page() {
  return <App systems={systems} />;
}
