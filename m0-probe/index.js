// M0 probe plugin — verifies the five seams DESIGN.md v0.4 depends on.
// It is a throwaway probe: install it, run the five checks in M0-VERIFY.md, then remove it.
//
// Tools:
//   m0_ask  — raise a plugin-originated human question (plain / plan-review / approval),
//             optionally timed; proves whether the Web client renders cards for a request
//             that is NOT an `ask_user_question` tool call.
//   m0_meta — return a value whose presentationMeta is N bytes; proves tool/result.meta
//             durability and gives the payload-size ceiling for meta.gate.

export const name = 'm0-probe'
export const inject = ['tools', 'userQuestions']

const text = value => [{ type: 'text', text: JSON.stringify(value) }]

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register({
    name: 'm0_ask',
    description: 'M0 probe only: ask the human through ctx.userQuestions. Never use in real work.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['plain', 'plan-review', 'approval'], default: 'plain' },
        detailChars: { type: 'integer', minimum: 0, maximum: 2000000, default: 0 },
        optionCount: { type: 'integer', minimum: 2, maximum: 10, default: 2 },
        timedMs: { type: 'integer', minimum: 1, maximum: 2147483647 },
        // Omit the owning agent: exercises the no-answerer rejection path (NO_PROVIDER).
        bare: { type: 'boolean', default: false },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(value),
      presentationMeta: (args, value) => ({
        gate: { questionId: 'm0-q1', kind: args.kind ?? 'plain', detailChars: args.detailChars ?? 0 },
        outcome: value.ok === true ? 'answered' : 'error',
        code: value.error?.code ?? null,
      }),
    },
    async execute(args, exec) {
      const kind = args.kind ?? 'plain'
      const detail = 'D'.repeat(args.detailChars ?? 0)
      const question = {
        id: 'm0-q1',
        header: `M0 probe (${kind})`,
        question: `M0 probe ${kind}: please answer.`,
        detail,
        options: Array.from({ length: args.optionCount ?? 2 }, (_, i) => ({
          id: `opt-${i + 1}`,
          label: i === 0 ? 'Approve' : i === 1 ? 'Reject' : `Option ${i + 1}`,
        })),
      }
      if (kind === 'plan-review') question.intent = { kind: 'plan-review', approve: 'Approve' }
      if (kind === 'approval') question.intent = { kind: 'approval', approve: 'Approve', reject: 'Reject' }

      const started = Date.now()
      const owner = args.bare === true ? {} : { agent: exec.agent }
      try {
        const answer = args.timedMs !== undefined && args.bare !== true
          ? await ctx.userQuestions.askTimed({ ...owner, signal: exec.signal, questions: [question] }, exec.callId, args.timedMs)
          : await ctx.userQuestions.ask({ ...owner, signal: exec.signal, questions: [question] })
        return { ok: true, mode: args.timedMs !== undefined ? 'timed' : 'blocking', elapsedMs: Date.now() - started, answers: answer.answers ?? answer }
      } catch (error) {
        return {
          ok: false,
          mode: args.timedMs !== undefined ? 'timed' : 'blocking',
          elapsedMs: Date.now() - started,
          error: { name: error?.name, code: error?.code, message: error?.message ?? String(error) },
        }
      }
    },
  }), 'm0-probe: m0_ask')

  ctx.effect(() => ctx.tools.register({
    name: 'm0_meta',
    description: 'M0 probe only: return a tool/result.meta payload of N bytes.',
    parameters: {
      type: 'object',
      properties: {
        bytes: { type: 'integer', minimum: 0, maximum: 4194304, default: 1024 },
        fill: { type: 'string', maxLength: 1, default: 'm' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => text({ ok: true, metaBytes: value.bytes }),
      presentationMeta: (args, value) => ({ blob: (args.fill ?? 'm').repeat(value.bytes) }),
    },
    async execute(args) {
      return { bytes: args.bytes ?? 1024 }
    },
  }), 'm0-probe: m0_meta')
}