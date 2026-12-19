/**
 * Finding a person or a choice by what was typed (a search box, never a decision about meaning):
 * every word typed must turn up in one of the texts — at its start, at the start of a word in it,
 * anywhere in it, or its letters in order ("mkt" finds "Marketing"). Case and accents don't count
 * ("jose" finds "José"). A higher score is a better match; null means it doesn't match.
 */
export function fuzzyScore(query: string, ...texts: ReadonlyArray<string | null | undefined>): number | null {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return 0
  const fields = texts.filter((t): t is string => typeof t === 'string' && t !== '').map(fold)
  let total = 0
  for (const word of words) {
    let best = 0
    for (const field of fields) best = Math.max(best, wordScore(word, field))
    if (best === 0) return null
    total += best
  }
  return total
}

/** The items that match, best first (ties keep their order). */
export function fuzzyFilter<T>(query: string, items: readonly T[], textsOf: (item: T) => ReadonlyArray<string | null | undefined>): T[] {
  if (query.trim() === '') return [...items]
  return items
    .map((item, i) => ({ item, i, score: fuzzyScore(query, ...textsOf(item)) }))
    .filter((x): x is { item: T; i: number; score: number } => x.score !== null)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.item)
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

function wordScore(word: string, field: string): number {
  if (field.startsWith(word)) return 4
  if (field.split(/[\s@._\-/()]+/).some((part) => part.startsWith(word))) return 3
  if (field.includes(word)) return 2
  if (word.length >= 2 && inOrder(word, field)) return 1
  return 0
}

function inOrder(word: string, field: string): boolean {
  let at = 0
  for (const ch of word) {
    at = field.indexOf(ch, at)
    if (at === -1) return false
    at += 1
  }
  return true
}
