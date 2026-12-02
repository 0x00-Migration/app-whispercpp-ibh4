import mapping from './t2s.json'

interface TrieNode {
  next: Map<string, TrieNode>
  value?: string
}

const root: TrieNode = { next: new Map() }
for (const [traditional, simplified] of Object.entries(mapping as Record<string, string>)) {
  let node = root
  for (const char of traditional) {
    let child = node.next.get(char)
    if (!child) {
      child = { next: new Map() }
      node.next.set(char, child)
    }
    node = child
  }
  node.value = simplified
}

/**
 * Convert Traditional Chinese to Simplified Chinese with longest-prefix matching.
 * The table is generated from OpenCC's t2s dictionaries by
 * scripts/benchmark/make_t2s.py (Apache-2.0); see server/t2s-NOTICE.txt.
 */
export function toSimplified(text: string): string {
  const chars = Array.from(text)
  let out = ''
  let index = 0
  while (index < chars.length) {
    let node: TrieNode | undefined = root
    let cursor = index
    let bestEnd = -1
    let bestValue = ''
    while (cursor < chars.length) {
      node = node.next.get(chars[cursor])
      if (!node) break
      cursor += 1
      if (node.value !== undefined) {
        bestEnd = cursor
        bestValue = node.value
      }
    }
    if (bestEnd > index) {
      out += bestValue
      index = bestEnd
    } else {
      out += chars[index]
      index += 1
    }
  }
  return out
}
