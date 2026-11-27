import { useEffect, useRef, useState } from 'react'
import { ApiError, searchSongs } from '../lib/api'
import { MIN_QUERY, normalizeQuery } from '../lib/guest'
import { LruCache } from '../lib/lru'
import type { Song } from '../types/ws'

export type SearchStatus = 'idle' | 'short' | 'loading' | 'done' | 'error'

export interface SearchResult {
  status: SearchStatus
  results: Song[]
  error?: 'rate_limited' | 'failed'
}

interface Settled {
  query: string
  status: 'done' | 'error'
  results: Song[]
  error?: 'rate_limited' | 'failed'
}

/**
 * Debounced song search with stale-request abort and a per-query in-memory cache.
 * Status is derived from the current query, so no state is set synchronously in the effect.
 */
export function useSongSearch(raw: string, delay = 350): SearchResult {
  const query = normalizeQuery(raw)
  const [settled, setSettled] = useState<Settled | null>(null)
  const cache = useRef(new LruCache<string, Song[]>(50))

  useEffect(() => {
    if (query.length < MIN_QUERY) return
    const key = query.toLowerCase()
    const ctrl = new AbortController()
    const timer = setTimeout(
      async () => {
        const cached = cache.current.get(key)
        if (cached) {
          setSettled({ query, status: 'done', results: cached })
          return
        }
        try {
          const results = await searchSongs(query, ctrl.signal)
          cache.current.set(key, results)
          setSettled({ query, status: 'done', results })
        } catch (err) {
          if (ctrl.signal.aborted) return
          const error = err instanceof ApiError && err.code === 'rate_limited' ? 'rate_limited' : 'failed'
          setSettled({ query, status: 'error', results: [], error })
        }
      },
      cache.current.has(key) ? 0 : delay,
    )
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [query, delay])

  if (query.length === 0) return { status: 'idle', results: [] }
  if (query.length < MIN_QUERY) return { status: 'short', results: [] }
  if (!settled || settled.query !== query) return { status: 'loading', results: settled?.results ?? [] }
  return settled
}
