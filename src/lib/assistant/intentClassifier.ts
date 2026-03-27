export type AssistantIntent =
  | "EMAIL_ACTION"
  | "SYSTEM_TASK"
  | "QUESTION"
  | "UNKNOWN";

export function classifyIntent(input: string): AssistantIntent {
  const text = input.toLowerCase();

  if (
    text.includes("create folder") ||
    text.includes("new folder") ||
    text.includes("filter") ||
    text.includes("rule") ||
    text.includes("move emails") ||
    text.includes("organize inbox")
  ) {
    return "SYSTEM_TASK";
  }

  if (
    text.includes("reply") ||
    text.includes("summarize") ||
    text.includes("follow up") ||
    text.includes("schedule")
  ) {
    return "EMAIL_ACTION";
  }

  if (text.includes("what should") || text.includes("what do you think")) {
    return "QUESTION";
  }

  return "UNKNOWN";
}
