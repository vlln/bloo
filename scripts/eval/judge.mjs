export function judgeInput(c, run) {
  return {
    input: c.input,
    priorTurns: c.setup.priorTurns ?? [],
    memory: run.memoryBefore ?? c.setup.memory ?? [],
    openTasks: c.setup.tasks ?? [],
    workspaceFiles: c.setup.files ?? {},
    calls: run.calls ?? [],
    toolResults: run.toolResults ?? [],
    toolTranscript: run.toolTranscript ?? [],
    messages: run.messages ?? [run.reply],
    ...(c.expect.judge.rubric === 'usage' && { filesBefore: run.filesBefore ?? {}, files: run.files ?? {} }),
    reference: c.expect.judge.reference,
    reply: run.reply,
  }
}
