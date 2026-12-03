export function EmptyPage({ title, note }: { title: string; note?: string }) {
	return (
		<section className="flex flex-col gap-2 p-6">
			<h1 className="text-lg font-medium">{title}</h1>
			<p className="text-sm text-neutral-500">{note ?? "Nothing here yet."}</p>
		</section>
	);
}
