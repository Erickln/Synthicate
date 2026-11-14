import { useCallback, useEffect, useRef } from 'react'
import { getGuestId } from '../lib/identity'
import { RoomSocket } from '../lib/socket'
import { useRoomStore } from '../stores/roomStore'
import type { ClientMessageType, ClientPayloads } from '../types/ws'

export type SendFn = <K extends ClientMessageType>(type: K, payload: ClientPayloads[K]) => string | null

interface Options {
  hostToken?: string | null
  nickname?: string
  enabled?: boolean
}

/** Connects to a room for the lifetime of the component and feeds the room store. */
export function useRoomConnection(code: string | null, { hostToken, nickname, enabled = true }: Options): SendFn {
  const socketRef = useRef<RoomSocket | null>(null)

  useEffect(() => {
    if (!code || !enabled) return
    const store = useRoomStore.getState()
    store.reset()
    const socket = new RoomSocket(
      code,
      { guestId: getGuestId(), nickname: nickname || undefined, hostToken: hostToken || undefined },
      {
        onMessage: (m) => useRoomStore.getState().handleMessage(m),
        onStatus: (s) => useRoomStore.getState().setStatus(s),
        onEnd: (r) => useRoomStore.getState().setEnd(r),
      },
    )
    socketRef.current = socket
    void socket.start()
    return () => {
      socket.stop()
      if (socketRef.current === socket) socketRef.current = null
    }
  }, [code, hostToken, nickname, enabled])

  return useCallback<SendFn>((type, payload) => socketRef.current?.send(type, payload) ?? null, [])
}
