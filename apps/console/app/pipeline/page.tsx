import { redirect } from "next/navigation";

/** The librarian pipeline page is retired: /pipeline now lands on the graph. */
export default function PipelinePage(): never {
	redirect("/graph");
}
