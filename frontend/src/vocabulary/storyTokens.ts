import type { StoryWord } from './types';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface TextSegment {
  text: string;
  word: StoryWord | null;
}

export function splitParagraphTokens(text: string, words: StoryWord[]): TextSegment[] {
  if (!words.length) return [{ text, word: null }];
  const sorted = [...words].sort((a, b) => b.term.length - a.term.length);
  const byTerm = new Map<string, StoryWord>();
  for (const word of sorted) {
    byTerm.set(word.term.toLowerCase(), word);
  }
  const pattern = new RegExp(
    `(?<!\\w)(${sorted.map((word) => escapeRegex(word.term)).join('|')})(?!\\w)`,
    'gi',
  );
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const matched = match[0];
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), word: null });
    }
    segments.push({
      text: matched,
      word: byTerm.get(matched.toLowerCase()) ?? null,
    });
    cursor = start + matched.length;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), word: null });
  }
  return segments;
}
