import type { WebContents } from 'electron'
import { TASK_HISTORY_CHANNELS } from '../../shared/task-history-api'
import { historyGitHub } from '../tasks/task-history-github'
import { onFeatureOff, whileFeatureOn } from '../settings/feature-switch'
import { historySessions } from '../tasks/task-history-session'
import { taskSources } from './task-board-ipc'
import { handleTrusted } from './trusted-ipc'

export function registerTaskHistoryIpc(): void {
  const sessions = historySessions(historyGitHub(taskSources))
  const watched = new WeakSet<WebContents>()
  // A window's session, its cursors and the rows it may read, go with the window.
  const owned = (sender: WebContents): number => {
    if (!watched.has(sender)) {
      watched.add(sender)
      const owner = sender.id
      sender.once('destroyed', () => sessions.close(owner))
    }
    return sender.id
  }
  // Tasks turned off ends every session; cancel and close stay open, as they only ever stop.
  onFeatureOff('tasks', sessions.closeAll)
  handleTrusted(TASK_HISTORY_CHANNELS.read, (event, request) =>
    whileFeatureOn('tasks', () => sessions.read(owned(event.sender), request))
  )
  handleTrusted(TASK_HISTORY_CHANNELS.details, (event, request) =>
    whileFeatureOn('tasks', () => sessions.details(owned(event.sender), request))
  )
  handleTrusted(TASK_HISTORY_CHANNELS.cancel, (event, session) => {
    sessions.cancel(owned(event.sender), session)
  })
  handleTrusted(TASK_HISTORY_CHANNELS.close, (event) => {
    sessions.close(owned(event.sender))
  })
}
