import { app } from 'electron'
import type { HunkAnswers, HunkPlace, HunkSessionView } from '../../shared/source-control-api'
import { claudeAgentCommand } from '../chat/chat-agent-launch'
import { runOneTurn } from '../chat/one-turn-agent'
import { settingsStore } from '../settings/settings-store'
import { hunkSessionIn, listHunkNotes, runHunk } from './hunk-notes'
import {
  ANSWER_AUTHOR,
  answeredQuestionsIn,
  answersIn,
  answersPrompt,
  type HunkQuestion,
  hunkPatchIn,
  questionsIn,
  selectedHunk
} from './hunk-questions'

/**
 * The hunk selected in a session's view, and its unanswered questions or why there are none.
 */
async function questionsHere(
  hunk: string,
  session: string
): Promise<{ place: HunkPlace | null; questions: HunkQuestion[] | string }> {
  const [got, listed] = await Promise.all([
    runHunk(hunk, ['session', 'get', session, '--json']),
    listHunkNotes(hunk, session, 'all')
  ])
  const selected = got === null ? null : selectedHunk(got)
  if (selected === null) return { place: null, questions: 'No hunk selected' }
  const questions = listed === null ? null : questionsIn(listed, selected)
  if (questions === null) return { place: selected, questions: 'hunk did not list its notes' }
  if (questions.length > 0) return { place: selected, questions }
  return {
    place: selected,
    questions:
      listed !== null && answeredQuestionsIn(listed, selected) > 0
        ? 'All notes here are answered'
        : 'No notes here: press c in hunk to write one'
  }
}

/** The hunk session running in a terminal, and how many questions its selected hunk holds. */
export async function hunkSessionView(hunk: string, terminalPid: number): Promise<HunkSessionView> {
  const session = await hunkSessionIn(hunk, terminalPid)
  if (session === null) return { session: null }
  const { place, questions } = await questionsHere(hunk, session)
  return typeof questions === 'string'
    ? { session, hunk: place, questions: 0, reason: questions }
    : { session, hunk: place, questions: questions.length, reason: null }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Has the Claude agent from Settings answer the selected hunk's questions, read-only, and posts
 * each answer in hunk as a reply under its question. Stopping `signal` ends the agent.
 */
export async function answerHunkQuestions(
  hunk: string,
  terminalPid: number,
  root: string,
  signal: AbortSignal
): Promise<HunkAnswers> {
  const session = await hunkSessionIn(hunk, terminalPid)
  if (session === null) return { status: 'none', reason: 'hunk isn’t running' }
  const { questions } = await questionsHere(hunk, session)
  if (typeof questions === 'string') return { status: 'none', reason: questions }
  // The agent only reads files: the diff it can't run git for comes with the questions.
  const [first] = questions
  const review = await runHunk(hunk, ['session', 'review', session, '--include-patch', '--json'])
  const patch = review === null || first === undefined ? null : hunkPatchIn(review, first)
  try {
    const { values } = await settingsStore.view()
    const command = await claudeAgentCommand(
      await settingsStore.agentProfile('claude'),
      root,
      app.getVersion(),
      app.getPath('userData')
    )
    const reply = await runOneTurn(
      { command, cwd: root },
      {
        purpose: 'hunk-answers',
        prompt: answersPrompt(root, questions, patch),
        model: values['chat.model'],
        effort: values['chat.effort']
      },
      signal
    )
    if (reply.stopReason === 'cancelled' || signal.aborted)
      return { status: 'failed', message: 'Stopped: hunk ended.' }
    const answers = answersIn(reply.text, questions)
    if (answers.length === 0)
      return {
        status: 'failed',
        message: 'The agent answered without answers Hatfield could read.'
      }
    const comments = answers.map((answer) => ({ ...answer, author: ANSWER_AUTHOR }))
    const applied = await runHunk(
      hunk,
      ['session', 'comment', 'apply', session, '--stdin', '--json'],
      JSON.stringify({ comments })
    )
    return applied === null
      ? { status: 'failed', message: 'hunk didn’t take the answers.' }
      : { status: 'answered', count: answers.length, asked: questions.length }
  } catch (error) {
    return { status: 'failed', message: message(error) }
  }
}
