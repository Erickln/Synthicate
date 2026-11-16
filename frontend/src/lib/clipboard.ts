import { t } from '../i18n/en'
import { useRoomStore } from '../stores/roomStore'

/** Copies the party link and confirms with a toast (or shows the link if copying is blocked). */
export async function copyPartyLink(url: string): Promise<void> {
  const store = useRoomStore.getState()
  try {
    await navigator.clipboard.writeText(url)
    store.pushToast(t.host.copied, 'info')
  } catch {
    store.pushToast(t.host.copyFailed + url, 'info')
  }
}
