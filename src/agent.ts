import { google } from "@ai-sdk/google";
import { streamText, type ModelMessage } from "ai";
import { config } from "./config.js";

const systemPrompt = () =>
  [
    "You are Chronos, a concise and accurate assistant.",
    `Today is ${new Date().toISOString().slice(0, 10)}.`,
    "If you are not sure about something, say so plainly.",
  ].join(" ");

export function runAgent(messages: ModelMessage[]) {
  return streamText({
    model: google(config.model),
    system: systemPrompt(),
    messages,
  });
}
