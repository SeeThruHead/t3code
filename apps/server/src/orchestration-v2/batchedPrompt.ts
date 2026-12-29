import {
  type OrchestrationV2ConversationMessage,
  withMessageSenderNote,
} from "@t3tools/contracts/orchestrationV2";
import { expandAssistantCitationsForProvider } from "@t3tools/shared/assistantCitations";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";

const MESSAGE_SEPARATOR = "\n\n---\n\n";

type PromptMessage = Pick<
  OrchestrationV2ConversationMessage,
  | "text"
  | "context"
  | "createdBy"
  | "creationSource"
  | "scheduledTaskId"
  | "senderThreadId"
  | "linkedSender"
>;

export function batchedPromptText(
  leadingPromptText: string,
  joinedMessages: ReadonlyArray<PromptMessage>,
): string {
  const joinedPromptTexts = joinedMessages.map((message) =>
    withMessageSenderNote(
      message,
      projectComposerContextForProvider({
        text: message.text,
        records: message.context?.records ?? [],
      }),
    ),
  );
  return [leadingPromptText, ...joinedPromptTexts].join(MESSAGE_SEPARATOR);
}

export function expandedPromptLength(
  messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "text">>,
): number {
  return expandAssistantCitationsForProvider(
    messages.map((message) => message.text).join(MESSAGE_SEPARATOR),
  ).length;
}
