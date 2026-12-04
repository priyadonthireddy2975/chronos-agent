type Turn = { role: "user" | "assistant"; content: string };

export function mergeConsecutive<T extends Turn>(turns: T[]): Turn[] {
  const merged: Turn[] = [];
  for (const turn of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) last.content = `${last.content}\n\n${turn.content}`;
    else merged.push({ role: turn.role, content: turn.content });
  }
  return merged;
}
