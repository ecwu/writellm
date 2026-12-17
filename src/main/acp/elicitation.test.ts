import { describe, expect, it } from 'vitest'
import {
  askUserArgsSchema,
  type AskUserAnswer,
  type AskUserResult
} from '../../shared/contracts/agent-tools'
import {
  ACP_ELICITATION_CANCEL_RESULT,
  ACP_ELICITATION_DECLINE_RESULT,
  ACP_ELICITATION_MAX_HEADER_CHARS,
  ACP_ELICITATION_MAX_OPTION_DESCRIPTION_CHARS,
  ACP_ELICITATION_MAX_OPTION_LABEL_CHARS,
  ACP_ELICITATION_MAX_QUESTION_CHARS,
  ACP_ELICITATION_OMIT_OPTION_LABEL,
  boundAcpAskUserArgs,
  AcpElicitationError,
  type AcpElicitationErrorCode,
  type AcpElicitationFormRequest,
  type AcpElicitationProperty,
  parseAcpElicitationRequest,
  toAcpElicitationAcceptResult,
  toAskUserArgs
} from './elicitation'

const SESSION_ID = 'sess_test_123'
const TOOL_CALL_ID = 'call_test_456'
const OTHER_ID = 'other_id'

function requestOf(
  properties: Record<string, unknown>,
  required?: readonly string[],
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    sessionId: SESSION_ID,
    toolCallId: TOOL_CALL_ID,
    mode: 'form',
    message: 'Choose how the writing task should continue.',
    requestedSchema: {
      type: 'object',
      properties,
      ...(required === undefined ? {} : { required })
    },
    ...overrides
  }
}

function bindingOf(overrides: Record<string, unknown> = {}): {
  sessionId: string
  toolCallId?: string | null
} {
  return { sessionId: SESSION_ID, toolCallId: TOOL_CALL_ID, ...overrides }
}

function parseForm(
  properties: Record<string, unknown>,
  required?: readonly string[],
  overrides: Record<string, unknown> = {}
): AcpElicitationFormRequest {
  return parseAcpElicitationRequest(requestOf(properties, required, overrides), bindingOf())
}

function answer(questionId: string, kind: 'option' | 'custom', value: string): AskUserAnswer {
  return { questionId, kind, value } as AskUserAnswer
}

function resultOf(...answers: AskUserAnswer[]): AskUserResult {
  return { answers }
}

function expectCode(callback: () => unknown, code: AcpElicitationErrorCode): AcpElicitationError {
  let caught: unknown
  try {
    callback()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(AcpElicitationError)
  if (!(caught instanceof AcpElicitationError)) {
    throw new Error('Expected an AcpElicitationError')
  }
  expect(caught.code).toBe(code)
  return caught
}

function optionLabels(property: AcpElicitationProperty): string[] {
  return property.choices.map((choice) => choice.label)
}

describe('parseAcpElicitationRequest', () => {
  it('maps required enum, free-text, and boolean properties to bounded questions', () => {
    const form = parseForm(
      {
        strategy: {
          type: 'string',
          title: 'Strategy',
          description: 'Pick the narrative approach.',
          enum: ['conservative', 'balanced']
        },
        notes: {
          type: 'string',
          title: 'Notes',
          description: 'Add a short note.',
          minLength: 2,
          maxLength: 10
        },
        proceed: { type: 'boolean', title: 'Proceed', default: true }
      },
      ['strategy', 'notes', 'proceed']
    )

    expect(form.sessionId).toBe(SESSION_ID)
    expect(form.toolCallId).toBe(TOOL_CALL_ID)
    expect(form.properties.map((property) => property.name)).toEqual([
      'strategy',
      'notes',
      'proceed'
    ])
    expect(form.properties.map((property) => property.questionId)).toEqual(['q1', 'q2', 'q3'])
    expect(form.questions.map((question) => question.id)).toEqual(['q1', 'q2', 'q3'])
    expect(form.questions).toHaveLength(3)

    for (const question of form.questions) {
      expect(question.header.length).toBeGreaterThan(0)
      expect([...question.header].length).toBeLessThanOrEqual(ACP_ELICITATION_MAX_HEADER_CHARS)
      expect(question.question.length).toBeGreaterThan(0)
      expect([...question.question].length).toBeLessThanOrEqual(ACP_ELICITATION_MAX_QUESTION_CHARS)
    }

    expect(form.questions[0]?.options.map((option) => option.label)).toEqual([
      'conservative',
      'balanced'
    ])
    expect(form.questions[1]?.options).toEqual([])
    expect(form.questions[2]?.options.map((option) => option.label)).toEqual(['Yes', 'No'])
    expect(form.questions[2]?.question).toContain('Default: Yes')

    const args = toAskUserArgs(form)
    expect(args.questions.map((question) => question.id)).toEqual(['q1', 'q2', 'q3'])
    expect(args.questions[0]?.options[0]?.label).toBe('conservative')
  })

  it('accepts missing toolCallId and explicit null as the same binding', () => {
    const input = requestOf({ style: { type: 'string', enum: ['a', 'b'] } }, ['style'])
    delete input.toolCallId
    const form = parseAcpElicitationRequest(input, { sessionId: SESSION_ID })
    expect(form.toolCallId).toBeNull()

    const nullInput = requestOf({ style: { type: 'string', enum: ['a', 'b'] } }, ['style'], {
      toolCallId: null
    })
    expect(
      parseAcpElicitationRequest(nullInput, { sessionId: SESSION_ID, toolCallId: null }).toolCallId
    ).toBeNull()
  })

  it('preserves oneOf titles as option labels and values as exact property values', () => {
    const form = parseForm(
      {
        priority: {
          type: 'string',
          title: 'Priority',
          oneOf: [
            { const: 'p0', title: 'Low' },
            { const: 'p1', title: 'High', description: 'Finish this first.' },
            { const: 'p2', title: 'Later' }
          ],
          default: 'p1'
        }
      },
      ['priority']
    )
    const property = form.properties[0]
    expect(property?.choices.map((choice) => choice.label)).toEqual(['Low', 'High', 'Later'])
    expect(
      property?.choices.map((choice) => (choice.role === 'omit' ? null : choice.value))
    ).toEqual(['p0', 'p1', 'p2'])
    expect(form.questions[0]?.question).toContain('Default: p1')

    const accepted = toAcpElicitationAcceptResult(form, resultOf(answer('q1', 'option', 'High')))
    expect(accepted).toEqual({ action: 'accept', content: { priority: 'p1' } })
  })

  it('adds a unique omission choice to every optional field', () => {
    const form = parseForm(
      {
        tone: { type: 'string', title: 'Tone', enum: ['warm', 'direct'] },
        count: { type: 'integer', title: 'Count', minimum: 1, maximum: 5, default: 2 },
        detail: { type: 'string', title: 'Detail' }
      },
      []
    )
    expect(form.properties.map((property) => property.required)).toEqual([false, false, false])
    expect(optionLabels(form.properties[0] as AcpElicitationProperty)).toEqual([
      'warm',
      'direct',
      ACP_ELICITATION_OMIT_OPTION_LABEL
    ])
    expect(optionLabels(form.properties[1] as AcpElicitationProperty)).toEqual([
      'Use default: 2',
      ACP_ELICITATION_OMIT_OPTION_LABEL
    ])
    expect(optionLabels(form.properties[2] as AcpElicitationProperty)).toEqual([
      ACP_ELICITATION_OMIT_OPTION_LABEL
    ])

    const omitted = toAcpElicitationAcceptResult(
      form,
      resultOf(
        answer('q1', 'option', ACP_ELICITATION_OMIT_OPTION_LABEL),
        answer('q2', 'option', ACP_ELICITATION_OMIT_OPTION_LABEL),
        answer('q3', 'option', ACP_ELICITATION_OMIT_OPTION_LABEL)
      )
    )
    expect(omitted).toEqual({ action: 'accept', content: {} })

    const mixed = toAcpElicitationAcceptResult(
      form,
      resultOf(
        answer('q1', 'option', ACP_ELICITATION_OMIT_OPTION_LABEL),
        answer('q2', 'option', 'Use default: 2'),
        answer('q3', 'custom', 'A small detail')
      )
    )
    expect(mixed).toEqual({
      action: 'accept',
      content: { count: 2, detail: 'A small detail' }
    })
  })

  it('does not fabricate a default when an optional field is explicitly omitted', () => {
    const form = parseForm({
      tone: { type: 'string', title: 'Tone', enum: ['warm', 'direct'], default: 'warm' }
    })
    const accepted = toAcpElicitationAcceptResult(
      form,
      resultOf(answer('q1', 'option', ACP_ELICITATION_OMIT_OPTION_LABEL))
    )
    expect(accepted.content).toEqual({})
    expect(accepted.content).not.toHaveProperty('tone')
  })

  it('keeps omission labels unique when a real choice uses the omission phrase', () => {
    const form = parseForm({
      tone: {
        type: 'string',
        title: 'Tone',
        enum: [ACP_ELICITATION_OMIT_OPTION_LABEL, 'direct']
      }
    })
    const property = form.properties[0] as AcpElicitationProperty
    const labels = optionLabels(property)
    expect(labels).toHaveLength(3)
    expect(new Set(labels).size).toBe(3)
    expect(labels[2]).toBe(ACP_ELICITATION_OMIT_OPTION_LABEL)

    const realChoiceLabel = labels[0] as string
    expect(realChoiceLabel).not.toBe(ACP_ELICITATION_OMIT_OPTION_LABEL)
    const accepted = toAcpElicitationAcceptResult(
      form,
      resultOf(answer('q1', 'option', realChoiceLabel))
    )
    expect(accepted.content).toEqual({ tone: ACP_ELICITATION_OMIT_OPTION_LABEL })
  })

  it('supports required free text with zero options and required defaults', () => {
    const free = parseForm({ text: { type: 'string', title: 'Text' } }, ['text'])
    expect(free.questions[0]?.options).toEqual([])
    expect(
      toAcpElicitationAcceptResult(free, resultOf(answer('q1', 'custom', 'typed answer')))
    ).toEqual({ action: 'accept', content: { text: 'typed answer' } })

    const withDefault = parseForm(
      { amount: { type: 'number', title: 'Amount', minimum: 0.5, maximum: 2.5, default: 1.5 } },
      ['amount']
    )
    expect(optionLabels(withDefault.properties[0] as AcpElicitationProperty)).toEqual([
      'Use default: 1.5'
    ])
    expect(
      toAcpElicitationAcceptResult(
        withDefault,
        resultOf(answer('q1', 'option', 'Use default: 1.5'))
      )
    ).toEqual({ action: 'accept', content: { amount: 1.5 } })
  })

  it('bounds headers and question text while preserving the form message', () => {
    const longMessage = 'A'.repeat(4_000)
    const form = parseForm(
      {
        veryLongPropertyName: {
          type: 'string',
          title: 'T'.repeat(200),
          description: 'D'.repeat(1_000),
          minLength: 1,
          maxLength: 4_096
        }
      },
      [],
      { message: longMessage }
    )
    expect(form.questions[0]?.header.length).toBeGreaterThan(0)
    expect([...form.questions[0].header].length).toBeLessThanOrEqual(
      ACP_ELICITATION_MAX_HEADER_CHARS
    )
    expect([...form.questions[0].question].length).toBeLessThanOrEqual(
      ACP_ELICITATION_MAX_QUESTION_CHARS
    )
    expect(form.questions[0]?.question).toContain(ACP_ELICITATION_OMIT_OPTION_LABEL)
    expect(form.questions[0]?.question).toContain('A'.repeat(10))
  })

  it('keeps option labels and descriptions within AskUser limits', () => {
    const longValue = 'V'.repeat(150)
    const longSecondValue = `${'V'.repeat(140)}2`
    const form = parseForm({
      choice: {
        type: 'string',
        title: 'Choice',
        description: 'C'.repeat(900),
        enum: [longValue, longSecondValue]
      }
    })
    for (const option of form.questions[0]?.options ?? []) {
      expect([...option.label].length).toBeLessThanOrEqual(ACP_ELICITATION_MAX_OPTION_LABEL_CHARS)
      expect([...option.description].length).toBeLessThanOrEqual(
        ACP_ELICITATION_MAX_OPTION_DESCRIPTION_CHARS
      )
      expect(option.description.length).toBeGreaterThan(0)
    }
    const labels = optionLabels(form.properties[0] as AcpElicitationProperty)
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels).toContain(ACP_ELICITATION_OMIT_OPTION_LABEL)
  })

  it('bounds Unicode headers and option labels by UTF-16 code units', () => {
    const emoji = '😀'
    const form = parseForm({
      choice: {
        type: 'string',
        title: emoji.repeat(20),
        description: emoji.repeat(300),
        enum: [emoji.repeat(80), `${emoji.repeat(60)}x`]
      }
    })
    const property = form.properties[0] as AcpElicitationProperty
    expect(form.questions[0]?.header.length).toBeLessThanOrEqual(ACP_ELICITATION_MAX_HEADER_CHARS)
    expect([...(form.questions[0]?.header ?? '')].length).toBeLessThanOrEqual(
      ACP_ELICITATION_MAX_HEADER_CHARS
    )
    expect([...(form.questions[0]?.question ?? '')].length).toBeLessThanOrEqual(
      ACP_ELICITATION_MAX_QUESTION_CHARS
    )
    for (const option of form.questions[0]?.options ?? []) {
      expect(option.label.length).toBeLessThanOrEqual(ACP_ELICITATION_MAX_OPTION_LABEL_CHARS)
      expect(option.description.length).toBeLessThanOrEqual(
        ACP_ELICITATION_MAX_OPTION_DESCRIPTION_CHARS
      )
    }
    const firstLabel = property.choices[0]?.label
    expect(firstLabel).toBeDefined()
    const accepted = toAcpElicitationAcceptResult(
      form,
      resultOf(answer('q1', 'option', firstLabel as string))
    )
    expect(accepted.content).toEqual({ choice: emoji.repeat(80) })
  })

  it('bounds direct ACP ask_user headers without rewriting question bodies', () => {
    const firstBody = 'Which protocol should the new section describe?'
    const secondBody = 'Which connection lifecycle and review behavior should the section explain?'
    const args = boundAcpAskUserArgs({
      questions: [
        { id: 'q1', header: 'ACP subject', question: firstBody, options: [] },
        {
          id: 'q2',
          header: 'Connection goals and implementation details',
          question: secondBody,
          options: []
        }
      ]
    })

    const parsed = askUserArgsSchema.parse(args)
    expect(parsed.questions).toHaveLength(2)
    expect(parsed.questions[0]?.header).toBe('ACP subject')
    expect([...(parsed.questions[1]?.header ?? '')].length).toBeLessThanOrEqual(
      ACP_ELICITATION_MAX_HEADER_CHARS
    )
    expect(parsed.questions[0]?.question).toBe(firstBody)
    expect(parsed.questions[1]?.question).toBe(secondBody)
  })

  it('returns stable decline and cancel results without deriving them from answers', () => {
    expect(ACP_ELICITATION_DECLINE_RESULT).toEqual({ action: 'decline' })
    expect(ACP_ELICITATION_CANCEL_RESULT).toEqual({ action: 'cancel' })
    expect(Object.isFrozen(ACP_ELICITATION_DECLINE_RESULT)).toBe(true)
    expect(Object.isFrozen(ACP_ELICITATION_CANCEL_RESULT)).toBe(true)
  })
})

describe('answer validation', () => {
  it('accepts custom values that satisfy enum, string, and numeric constraints', () => {
    const stringForm = parseForm(
      {
        mode: { type: 'string', enum: ['first', 'second'] },
        notes: { type: 'string', minLength: 2, maxLength: 4 },
        count: { type: 'integer', minimum: 1, maximum: 5 }
      },
      ['mode', 'notes', 'count']
    )
    const stringAccepted = toAcpElicitationAcceptResult(
      stringForm,
      resultOf(
        answer('q1', 'custom', 'second'),
        answer('q2', 'custom', 'abcd'),
        answer('q3', 'custom', '5')
      )
    )
    expect(stringAccepted).toEqual({
      action: 'accept',
      content: { mode: 'second', notes: 'abcd', count: 5 }
    })

    const numericForm = parseForm(
      {
        ratio: { type: 'number', minimum: 0.5, maximum: 1.5 },
        enabled: { type: 'boolean' }
      },
      ['ratio', 'enabled']
    )
    const numericAccepted = toAcpElicitationAcceptResult(
      numericForm,
      resultOf(answer('q1', 'custom', '1.25'), answer('q2', 'custom', 'TRUE'))
    )
    expect(numericAccepted).toEqual({
      action: 'accept',
      content: { ratio: 1.25, enabled: true }
    })
  })

  it('accepts formatted strings only when they match the declared format', () => {
    const form = parseForm(
      {
        email: { type: 'string', format: 'email' },
        day: { type: 'string', format: 'date' },
        site: { type: 'string', format: 'uri' }
      },
      ['email', 'day', 'site']
    )
    expect(
      toAcpElicitationAcceptResult(
        form,
        resultOf(
          answer('q1', 'custom', 'writer@example.com'),
          answer('q2', 'custom', '2026-12-08'),
          answer('q3', 'custom', 'https://example.com/notes')
        )
      )
    ).toEqual({
      action: 'accept',
      content: {
        email: 'writer@example.com',
        day: '2026-12-08',
        site: 'https://example.com/notes'
      }
    })
    expectCode(
      () =>
        toAcpElicitationAcceptResult(
          form,
          resultOf(
            answer('q1', 'custom', 'not-an-email'),
            answer('q2', 'custom', '2026-12-08'),
            answer('q3', 'custom', 'https://example.com/notes')
          )
        ),
      'ACP_ELICITATION_INVALID_ANSWER'
    )
    expectCode(
      () =>
        toAcpElicitationAcceptResult(
          form,
          resultOf(
            answer('q1', 'custom', 'writer@example.com'),
            answer('q2', 'custom', '2026-02-30'),
            answer('q3', 'custom', 'https://example.com/notes')
          )
        ),
      'ACP_ELICITATION_INVALID_ANSWER'
    )
  })

  it('rejects invalid custom values and unknown option labels', () => {
    const form = parseForm(
      {
        choice: { type: 'string', enum: ['a', 'b'] },
        flag: { type: 'boolean' },
        text: { type: 'string', minLength: 2, maxLength: 3 }
      },
      ['choice', 'flag', 'text']
    )
    const numericForm = parseForm({ count: { type: 'integer', minimum: 1, maximum: 3 } }, ['count'])
    const cases: Array<{ form: AcpElicitationFormRequest; result: AskUserResult }> = [
      {
        form,
        result: resultOf(
          answer('q1', 'custom', 'c'),
          answer('q2', 'custom', 'true'),
          answer('q3', 'custom', 'ab')
        )
      },
      {
        form,
        result: resultOf(
          answer('q1', 'custom', 'a'),
          answer('q2', 'custom', 'maybe'),
          answer('q3', 'custom', 'ab')
        )
      },
      {
        form,
        result: resultOf(
          answer('q1', 'custom', 'a'),
          answer('q2', 'custom', 'true'),
          answer('q3', 'custom', 'a')
        )
      },
      {
        form,
        result: resultOf(
          answer('q1', 'option', 'Not an option'),
          answer('q2', 'custom', 'true'),
          answer('q3', 'custom', 'ab')
        )
      },
      {
        form,
        result: resultOf(
          answer('q1', 'custom', ''),
          answer('q2', 'custom', 'true'),
          answer('q3', 'custom', 'ab')
        )
      },
      {
        form: numericForm,
        result: resultOf(answer('q1', 'custom', '4'))
      },
      {
        form: numericForm,
        result: resultOf(answer('q1', 'custom', '2.5'))
      }
    ]
    for (const testCase of cases) {
      expectCode(
        () => toAcpElicitationAcceptResult(testCase.form, testCase.result),
        'ACP_ELICITATION_INVALID_ANSWER'
      )
    }
  })

  it('rejects missing, extra, reordered, or mismatched answers', () => {
    const form = parseForm(
      {
        first: { type: 'string', enum: ['a', 'b'] },
        second: { type: 'string', enum: ['c', 'd'] }
      },
      ['first', 'second']
    )
    const valid = resultOf(answer('q1', 'option', 'a'), answer('q2', 'option', 'c'))
    expect(toAcpElicitationAcceptResult(form, valid).content).toEqual({ first: 'a', second: 'c' })

    const invalidResults = [
      resultOf(answer('q1', 'option', 'a')),
      resultOf(
        answer('q1', 'option', 'a'),
        answer('q2', 'option', 'c'),
        answer('q1', 'option', 'a')
      ),
      resultOf(answer('q2', 'option', 'c'), answer('q1', 'option', 'a')),
      resultOf(answer('q1', 'option', 'a'), answer('q1', 'option', 'c')),
      resultOf(answer('q1', 'option', 'a'), answer('q3', 'option', 'c')),
      { answers: 'not-an-array' } as unknown as AskUserResult,
      {} as AskUserResult
    ]
    for (const invalidResult of invalidResults) {
      expectCode(
        () => toAcpElicitationAcceptResult(form, invalidResult),
        'ACP_ELICITATION_INVALID_ANSWER'
      )
    }
  })

  it('rejects omission for required fields and unknown option labels', () => {
    const form = parseForm({ choice: { type: 'string', enum: ['a', 'b'] } }, ['choice'])
    expectCode(
      () =>
        toAcpElicitationAcceptResult(
          form,
          resultOf(answer('q1', 'option', ACP_ELICITATION_OMIT_OPTION_LABEL))
        ),
      'ACP_ELICITATION_INVALID_ANSWER'
    )
    expectCode(
      () => toAcpElicitationAcceptResult(form, resultOf(answer('q1', 'option', 'c'))),
      'ACP_ELICITATION_INVALID_ANSWER'
    )
  })
})

describe('secret and unsupported requests', () => {
  it('rejects suspicious field names without leaking schema content', () => {
    const marker = 'unique-private-marker-9f3a'
    const error = expectCode(
      () =>
        parseForm({
          apiKey: {
            type: 'string',
            title: 'API key',
            description: `Enter the ${marker} value.`
          }
        }),
      'ACP_ELICITATION_SECRET_REQUEST'
    )
    expect(error.message).not.toContain('apiKey')
    expect(error.message).not.toContain(marker)
  })

  it('rejects suspicious messages and titled choices without leaking content', () => {
    const messageError = expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf({ note: { type: 'string' } }, undefined, {
            message: 'Enter your password to continue.'
          }),
          bindingOf()
        ),
      'ACP_ELICITATION_SECRET_REQUEST'
    )
    expect(messageError.message).not.toContain('password')

    const choiceError = expectCode(
      () =>
        parseForm({
          key: {
            type: 'string',
            oneOf: [
              { const: 'one', title: 'Private key' },
              { const: 'two', title: 'Other' }
            ]
          }
        }),
      'ACP_ELICITATION_SECRET_REQUEST'
    )
    expect(choiceError.message).not.toContain('Private key')
  })

  it('rejects the password string format', () => {
    expectCode(
      () => parseForm({ value: { type: 'string', format: 'password' } }),
      'ACP_ELICITATION_SECRET_REQUEST'
    )
  })

  it('allows ordinary profile fields that are not secrets', () => {
    const form = parseForm(
      {
        username: { type: 'string', title: 'Username' },
        email: { type: 'string', title: 'Email', format: 'email' },
        secretary: { type: 'string', title: 'Secretary' }
      },
      ['username', 'email', 'secretary']
    )
    expect(form.properties.map((property) => property.name)).toEqual([
      'username',
      'email',
      'secretary'
    ])
  })

  it('rejects URL mode and request-scoped elicitations', () => {
    expectCode(
      () =>
        parseAcpElicitationRequest(
          {
            sessionId: SESSION_ID,
            mode: 'url',
            message: 'Open this page.',
            elicitationId: 'elicitation-1',
            url: 'https://example.com/authorize'
          },
          bindingOf()
        ),
      'ACP_ELICITATION_UNSUPPORTED_REQUEST'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          {
            requestId: 42,
            mode: 'form',
            message: 'Choose a value.',
            requestedSchema: {
              type: 'object',
              properties: { value: { type: 'string', enum: ['a', 'b'] } },
              required: ['value']
            }
          },
          bindingOf()
        ),
      'ACP_ELICITATION_UNSUPPORTED_REQUEST'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf({ value: { type: 'string' } }, undefined, {
            mode: 'custom-mode'
          }),
          bindingOf()
        ),
      'ACP_ELICITATION_UNSUPPORTED_REQUEST'
    )
  })

  it('rejects unsupported schema shapes', () => {
    const cases: Record<string, unknown>[] = [
      { selected: { type: 'array', items: { type: 'string' } } },
      { selected: { type: 'object' } },
      { selected: { type: 'string', pattern: '^a+$' } },
      { selected: { type: 'string', additionalProperties: false } },
      { selected: { type: 'string', $ref: '#/definitions/value' } },
      { selected: { type: 'number', minimum: 5, maximum: 1 } },
      { selected: { type: 'string', enum: ['a', 'a'] } },
      { selected: { type: 'string', enum: ['a'], default: 'b' } },
      { selected: { type: 'string', format: 'uuid' } },
      { selected: { type: 'string', enum: ['a'], minLength: 2 } },
      { selected: { type: 'string', maxLength: 0 } },
      { selected: { type: 'string', oneOf: [{ const: 'a' }] } },
      { selected: { type: 'number', minimum: 1, maximum: 2, default: 3 } },
      { selected: { type: 'string', minLength: 2, default: 'a' } },
      { selected: { type: 'boolean', default: 'yes' } },
      { selected: { type: 'integer', minimum: 1.5 } },
      {
        selected: {
          type: 'string',
          oneOf: [
            { const: 'a', title: 'A' },
            { const: 'a', title: 'B' }
          ]
        }
      }
    ]
    for (const properties of cases) {
      expectCode(() => parseForm(properties, ['selected']), 'ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
  })

  it('rejects enum choice counts that cannot fit AskUser options', () => {
    expectCode(
      () => parseForm({ value: { type: 'string', enum: ['a', 'b', 'c', 'd', 'e'] } }, ['value']),
      'ACP_ELICITATION_UNSUPPORTED_SCHEMA'
    )
    expectCode(
      () =>
        parseForm({
          value: { type: 'string', enum: ['a', 'b', 'c', 'd'] }
        }),
      'ACP_ELICITATION_UNSUPPORTED_SCHEMA'
    )
    expect(
      parseForm({ value: { type: 'string', enum: ['a', 'b', 'c'] } }, undefined).questions[0]
        ?.options
    ).toHaveLength(4)
  })

  it('rejects invalid shapes, limits, and unknown request keys', () => {
    expectCode(
      () => parseAcpElicitationRequest(null, bindingOf()),
      'ACP_ELICITATION_INVALID_REQUEST'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf({ value: { type: 'string' } }, undefined, { mode: undefined }),
          bindingOf()
        ),
      'ACP_ELICITATION_INVALID_REQUEST'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf({ value: { type: 'string' } }, undefined, { message: '   ' }),
          bindingOf()
        ),
      'ACP_ELICITATION_INVALID_REQUEST'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf({ value: { type: 'string' } }, undefined, {
            message: 'm'.repeat(4_097)
          }),
          bindingOf()
        ),
      'ACP_ELICITATION_LIMIT_EXCEEDED'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf({ value: { type: 'string' } }, undefined, {
            _meta: { blob: 'x'.repeat(33 * 1_024) }
          }),
          bindingOf()
        ),
      'ACP_ELICITATION_LIMIT_EXCEEDED'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          {
            ...requestOf(
              {
                value: {
                  type: 'object',
                  properties: {}
                }
              },
              undefined,
              { unexpected: true }
            )
          },
          bindingOf()
        ),
      'ACP_ELICITATION_UNSUPPORTED_REQUEST'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf(
            {
              value: { type: 'string' },
              other: { type: 'string' },
              third: { type: 'string' },
              fourth: { type: 'string' }
            },
            undefined
          ),
          bindingOf()
        ),
      'ACP_ELICITATION_LIMIT_EXCEEDED'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf(
            {
              value: { type: 'string' },
              other: { type: 'string' },
              third: { type: 'string' },
              fourth: { type: 'string' }
            },
            undefined,
            {
              requestedSchema: {
                type: 'object',
                _meta: { blob: 'x'.repeat(17 * 1_024) },
                properties: { value: { type: 'string' } }
              }
            }
          ),
          bindingOf()
        ),
      'ACP_ELICITATION_LIMIT_EXCEEDED'
    )
    expectCode(
      () => parseForm({ ['a'.repeat(65)]: { type: 'string' } }),
      'ACP_ELICITATION_LIMIT_EXCEEDED'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(
          requestOf({ value: { type: 'string' } }, ['missing']),
          bindingOf()
        ),
      'ACP_ELICITATION_UNSUPPORTED_SCHEMA'
    )
    expectCode(() => parseForm({}), 'ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  })

  it('requires exact session and tool call binding', () => {
    const input = requestOf({ value: { type: 'string', enum: ['a', 'b'] } }, ['value'])
    expectCode(
      () => parseAcpElicitationRequest(input, { ...bindingOf(), sessionId: OTHER_ID }),
      'ACP_ELICITATION_BINDING_MISMATCH'
    )
    expectCode(
      () => parseAcpElicitationRequest(input, { ...bindingOf(), toolCallId: OTHER_ID }),
      'ACP_ELICITATION_BINDING_MISMATCH'
    )
    expectCode(
      () => parseAcpElicitationRequest(input, { sessionId: SESSION_ID }),
      'ACP_ELICITATION_BINDING_MISMATCH'
    )
    const withoutToolCall = requestOf({ value: { type: 'string' } })
    delete withoutToolCall.toolCallId
    expectCode(
      () => parseAcpElicitationRequest(withoutToolCall, bindingOf()),
      'ACP_ELICITATION_BINDING_MISMATCH'
    )
    expectCode(
      () =>
        parseAcpElicitationRequest(input, {
          sessionId: SESSION_ID,
          toolCallId: null
        }),
      'ACP_ELICITATION_BINDING_MISMATCH'
    )
  })

  it('never includes raw answer content in an error message', () => {
    const form = parseForm({ value: { type: 'string', enum: ['a', 'b'] } }, ['value'])
    const marker = 'raw-answer-marker-c0ffee'
    const error = expectCode(
      () => toAcpElicitationAcceptResult(form, resultOf(answer('q1', 'custom', marker))),
      'ACP_ELICITATION_INVALID_ANSWER'
    )
    expect(error.message).not.toContain(marker)
  })
})
