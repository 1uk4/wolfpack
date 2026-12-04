"use client";
// A closed ask in the transcript: a paged questionnaire is the compact Q → A record (TH-01.25, TH-11.23); a single-page ask is the answered card.
import type { ReactNode } from "react";
import { answerRecordFromCard, dismissedAnswer } from "../../model/ask-answer";
import { closedOf, type CardCall } from "../../model/thread-cards";
import { AnsweredCard } from "./answered-card";
import { AskRecord } from "./AskRecord";

export function SettledAsk({ threadId, call }: { threadId: string; call: CardCall }): ReactNode {
	const closed = closedOf(call);
	if (call.card.paged || call.card.steps) {
		const diagramUrl = (id: string) => `/api/threads/${encodeURIComponent(threadId)}/diagrams/${encodeURIComponent(id)}`;
		return (
			<AskRecord callId="" card={call.card} {...(closed ? { closed } : {})} {...(call.dismissed ? { dismissed: true } : {})} {...(call.answer ? { answer: call.answer } : {})} {...(call.pageAnswers ? { pageAnswers: call.pageAnswers } : {})} {...(call.pagesDone !== undefined ? { pagesDone: call.pagesDone } : {})} {...(call.note ? { note: call.note } : {})} {...(call.draft ? { draft: call.draft } : {})} pending={false} diagramUrl={diagramUrl} />
		);
	}
	const record = call.answer ? answerRecordFromCard(call.card, call.answer) : dismissedAnswer(call.card.title ?? call.card.fields[0]?.label ?? "");
	return <AnsweredCard answer={record} />;
}
