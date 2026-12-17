import type { AskUserArgs, AskUserResult } from '../../shared/contracts/agent-tools'

/**
 * Bounded conversion between ACP v1 session-scoped form elicitation/create and
 * WriteLLM Agent clarification questions.
 *
 * This module only parses and converts. Main still owns authorization: it must
 * verify the active run/session binding before routing the converted
 * `AskUserArgs` through the existing clarification surface. URL and
 * request-scoped elicitations are deliberately unsupported, and form
 * elicitation never collects secrets.
 */

export const ACP_ELICITATION_MAX_REQUEST_BYTES = 32 * 1024
export const ACP_ELICITATION_MAX_SCHEMA_BYTES = 16 * 1024
export const ACP_ELICITATION_MAX_MESSAGE_BYTES = 4 * 1024
export const ACP_ELICITATION_MAX_PROPERTIES = 3
export const ACP_ELICITATION_MAX_PROPERTY_NAME_BYTES = 64
export const ACP_ELICITATION_MAX_PROPERTY_TITLE_CHARS = 200
export const ACP_ELICITATION_MAX_PROPERTY_DESCRIPTION_CHARS = 1_000
export const ACP_ELICITATION_MAX_SCHEMA_TITLE_CHARS = 200
export const ACP_ELICITATION_MAX_SCHEMA_DESCRIPTION_CHARS = 1_000
export const ACP_ELICITATION_MAX_ID_BYTES = 1_024
export const ACP_ELICITATION_MAX_QUESTION_CHARS = 1_000
export const ACP_ELICITATION_MAX_HEADER_CHARS = 12
export const ACP_ELICITATION_MAX_OPTIONS = 4
export const ACP_ELICITATION_MAX_OPTION_LABEL_CHARS = 100
export const ACP_ELICITATION_MAX_OPTION_DESCRIPTION_CHARS = 500
export const ACP_ELICITATION_MAX_STRING_VALUE_CHARS = 4_096
export const ACP_ELICITATION_MAX_STRING_VALUE_BYTES = 16 * 1024
export const ACP_ELICITATION_MAX_CONTENT_BYTES = 64 * 1024
export const ACP_ELICITATION_OMIT_OPTION_LABEL = 'Omit optional field'

export type AcpElicitationErrorCode =
  | 'ACP_ELICITATION_INVALID_REQUEST'
  | 'ACP_ELICITATION_UNSUPPORTED_REQUEST'
  | 'ACP_ELICITATION_BINDING_MISMATCH'
  | 'ACP_ELICITATION_LIMIT_EXCEEDED'
  | 'ACP_ELICITATION_UNSUPPORTED_SCHEMA'
  | 'ACP_ELICITATION_SECRET_REQUEST'
  | 'ACP_ELICITATION_INVALID_ANSWER'

const ERROR_MESSAGES: Record<AcpElicitationErrorCode, string> = {
  ACP_ELICITATION_INVALID_REQUEST: 'The harness sent an invalid elicitation request.',
  ACP_ELICITATION_UNSUPPORTED_REQUEST:
    'The harness requested an elicitation mode or scope that WriteLLM does not support.',
  ACP_ELICITATION_BINDING_MISMATCH: 'The harness elicitation does not match the active session.',
  ACP_ELICITATION_LIMIT_EXCEEDED: 'The harness elicitation exceeds WriteLLM limits.',
  ACP_ELICITATION_UNSUPPORTED_SCHEMA:
    'The harness requested a form that WriteLLM does not support.',
  ACP_ELICITATION_SECRET_REQUEST:
    'The harness requested sensitive information that WriteLLM cannot collect in a form.',
  ACP_ELICITATION_INVALID_ANSWER: 'The clarification answer does not match the requested form.'
}

/**
 * A stable, content-free elicitation failure. The message never includes raw
 * schema, message, property, option, or answer content, so it is safe to log or
 * return to the ACP peer.
 */
export class AcpElicitationError extends Error {
  readonly code: AcpElicitationErrorCode

  constructor(code: AcpElicitationErrorCode, options?: ErrorOptions) {
    super(ERROR_MESSAGES[code], options)
    this.name = 'AcpElicitationError'
    this.code = code
  }
}

export interface AcpElicitationBinding {
  readonly sessionId: string
  readonly toolCallId?: string | null
}

export type AcpElicitationQuestionId = 'q1' | 'q2' | 'q3'
export type AcpElicitationPropertyType = 'string' | 'number' | 'integer' | 'boolean'
export type AcpElicitationStringFormat = 'email' | 'uri' | 'date' | 'date-time'
export type AcpElicitationValue = string | number | boolean

export type AcpElicitationChoice =
  | {
      readonly label: string
      readonly role: 'value' | 'default'
      readonly value: AcpElicitationValue
    }
  | {
      readonly label: string
      readonly role: 'omit'
    }

export interface AcpElicitationProperty {
  readonly name: string
  readonly questionId: AcpElicitationQuestionId
  readonly required: boolean
  readonly type: AcpElicitationPropertyType
  readonly title?: string
  readonly description?: string
  readonly defaultValue?: AcpElicitationValue
  /** Exact allowed values for an enum or titled single-select property. */
  readonly allowedValues?: readonly string[]
  readonly minLength?: number
  readonly maxLength?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly format?: AcpElicitationStringFormat
  readonly choices: readonly AcpElicitationChoice[]
}

export interface AcpElicitationFormRequest {
  readonly sessionId: string
  readonly toolCallId: string | null
  readonly message: string
  readonly title?: string
  readonly description?: string
  readonly properties: readonly AcpElicitationProperty[]
  readonly questions: AskUserArgs['questions']
}

export interface AcpElicitationAcceptResult {
  readonly action: 'accept'
  readonly content: Readonly<Record<string, AcpElicitationValue>>
}

export interface AcpElicitationDeclineResult {
  readonly action: 'decline'
}

export interface AcpElicitationCancelResult {
  readonly action: 'cancel'
}

export type AcpElicitationResponse =
  | AcpElicitationAcceptResult
  | AcpElicitationDeclineResult
  | AcpElicitationCancelResult

/** Stable results for integration code; they are never derived from answers. */
export const ACP_ELICITATION_DECLINE_RESULT: AcpElicitationDeclineResult = Object.freeze({
  action: 'decline'
})

export const ACP_ELICITATION_CANCEL_RESULT: AcpElicitationCancelResult = Object.freeze({
  action: 'cancel'
})

interface ParsedChoiceSource {
  readonly value: string
  readonly label?: string
  readonly description?: string
}

interface ParsedProperty {
  readonly name: string
  readonly required: boolean
  readonly type: AcpElicitationPropertyType
  readonly title?: string
  readonly description?: string
  readonly defaultValue?: AcpElicitationValue
  readonly allowedValues?: readonly string[]
  readonly choiceSources?: readonly ParsedChoiceSource[]
  readonly minLength?: number
  readonly maxLength?: number
  readonly minimum?: number
  readonly maximum?: number
  readonly format?: AcpElicitationStringFormat
}

interface ParsedSchema {
  readonly title?: string
  readonly description?: string
  readonly properties: readonly ParsedProperty[]
}

interface FinalizedProperty {
  readonly property: AcpElicitationProperty
  readonly question: AskUserArgs['questions'][number]
}

const QUESTION_IDS = ['q1', 'q2', 'q3'] as const
const OMIT_LABEL = ACP_ELICITATION_OMIT_OPTION_LABEL
const OMIT_DESCRIPTION = 'Leave this optional field out of the response.'
const DEFAULT_DESCRIPTION = 'Use the default value declared by the harness.'
const MAX_HEADER_BYTES = 128

const REQUEST_KEYS = new Set([
  'sessionId',
  'toolCallId',
  'requestId',
  'mode',
  'message',
  'requestedSchema',
  '_meta'
])
const SCHEMA_KEYS = new Set(['type', 'title', 'description', 'properties', 'required', '_meta'])
const COMMON_PROPERTY_KEYS = ['type', 'title', 'description', 'default', '_meta'] as const
const STRING_PROPERTY_KEYS = [
  ...COMMON_PROPERTY_KEYS,
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'enum',
  'oneOf'
] as const
const NUMBER_PROPERTY_KEYS = [...COMMON_PROPERTY_KEYS, 'minimum', 'maximum'] as const
const BOOLEAN_PROPERTY_KEYS = [...COMMON_PROPERTY_KEYS] as const
const ENUM_OPTION_KEYS = new Set(['const', 'title', 'description', '_meta'])
const DANGEROUS_PROPERTY_NAMES = new Set(['__proto__', 'prototype', 'constructor'])

const SECRET_COMPACT_TERMS = [
  'password',
  'passwd',
  'passphrase',
  'passcode',
  'credential',
  'apikey',
  'accesskey',
  'secretkey',
  'privatekey',
  'clientsecret',
  'authcode',
  'recoverycode',
  'backupcode',
  'seedphrase',
  'cardnumber',
  'creditcard',
  'securitycode',
  'socialsecurity',
  'onetimecode',
  'twofactorcode',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'idtoken',
  'bearertoken'
] as const
const SECRET_WORD_TERMS = new Set([
  'password',
  'passwd',
  'passphrase',
  'passcode',
  'secret',
  'secrets',
  'credential',
  'credentials',
  'token',
  'tokens',
  'mnemonic',
  'mnemonics',
  'cvv',
  'cvc',
  'pin',
  'pwd',
  'pass',
  'otp',
  'ssn',
  '2fa'
])
const SAFE_STRING_FORMATS = new Set<AcpElicitationStringFormat>([
  'email',
  'uri',
  'date',
  'date-time'
])

function elicitationError(code: AcpElicitationErrorCode, cause?: unknown): AcpElicitationError {
  return new AcpElicitationError(code, cause === undefined ? undefined : { cause })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

function characterLength(value: string): number {
  return [...value].length
}

function truncateText(value: string, maxCharacters: number): string {
  if (value.length <= maxCharacters) return value
  if (maxCharacters <= 0) return ''
  let end = maxCharacters - 1
  const code = end > 0 ? value.charCodeAt(end - 1) : 0
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return `${value.slice(0, Math.max(0, end))}…`
}

function isControlCharacter(character: string): boolean {
  const code = character.codePointAt(0) ?? 0
  return code < 0x20 || code === 0x7f
}

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    if (isControlCharacter(character)) return true
  }
  return false
}

function replaceControlCharacters(value: string, keepLineBreaks: boolean): string {
  let result = ''
  for (const character of value.replace(/\r\n?/gu, '\n')) {
    if (character === '\n' || character === '\t') {
      result += keepLineBreaks ? character : ' '
      continue
    }
    result += isControlCharacter(character) ? ' ' : character
  }
  return result
}

function normalizeInline(value: string): string {
  return replaceControlCharacters(value, false).replace(/\s+/gu, ' ').trim()
}

function normalizeMultiline(value: string): string {
  return replaceControlCharacters(value, true).trim()
}

function jsonText(value: unknown, code: AcpElicitationErrorCode): string {
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch (error) {
    throw elicitationError(code, error)
  }
  if (text === undefined) throw elicitationError(code)
  return text
}

function assertJsonBytes(
  value: unknown,
  maximumBytes: number,
  code: AcpElicitationErrorCode
): void {
  if (byteLength(jsonText(value, code)) > maximumBytes) throw elicitationError(code)
}

function containsSecretRequest(values: readonly (string | undefined)[]): boolean {
  for (const value of values) {
    if (value === undefined || value.length === 0) continue
    const normalized = value
      .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, ' ')
      .trim()
    if (normalized.length === 0) continue
    const compact = normalized.replace(/ /gu, '')
    if (SECRET_COMPACT_TERMS.some((term) => compact.includes(term))) return true
    if (normalized.split(' ').some((word) => SECRET_WORD_TERMS.has(word))) return true
  }
  return false
}

function assertNoSecretRequest(values: readonly (string | undefined)[]): void {
  if (containsSecretRequest(values)) throw elicitationError('ACP_ELICITATION_SECRET_REQUEST')
}

function allowedKeys(
  record: Record<string, unknown>,
  keys: readonly string[],
  code: AcpElicitationErrorCode
): void {
  const allowed = new Set(keys)
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw elicitationError(code)
  }
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
  maximumCharacters: number
): string | undefined {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  if (characterLength(value) > maximumCharacters) {
    throw elicitationError('ACP_ELICITATION_LIMIT_EXCEEDED')
  }
  const normalized = normalizeMultiline(value)
  return normalized.length === 0 ? undefined : normalized
}

function readOptionalNonNegativeInteger(
  record: Record<string, unknown>,
  key: string
): number | undefined {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  return value
}

function readOptionalFiniteNumber(
  record: Record<string, unknown>,
  key: string,
  integerOnly: boolean
): number | undefined {
  const value = record[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  if (integerOnly && !Number.isSafeInteger(value)) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  return value
}

function parseStringFormat(value: unknown): AcpElicitationStringFormat | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  const format = value.trim().toLowerCase()
  if (format === 'password' || format === 'secret') {
    throw elicitationError('ACP_ELICITATION_SECRET_REQUEST')
  }
  if (SAFE_STRING_FORMATS.has(format as AcpElicitationStringFormat)) {
    return format as AcpElicitationStringFormat
  }
  throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
}

function hasValidFormat(value: string, format: AcpElicitationStringFormat): boolean {
  if (format === 'email') {
    return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)
  }
  if (format === 'uri') {
    return value.length <= 2_048 && URL.canParse(value)
  }
  if (format === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
    const timestamp = Date.parse(`${value}T00:00:00.000Z`)
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(value)
  }
  if (!/^\d{4}-\d{2}-\d{2}T/u.test(value)) return false
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp)
}

function isStringValueAllowed(
  value: string,
  minLength: number | undefined,
  maxLength: number | undefined,
  format: AcpElicitationStringFormat | undefined
): boolean {
  if (value.includes('\u0000')) return false
  if (value.length > ACP_ELICITATION_MAX_STRING_VALUE_CHARS) return false
  const length = characterLength(value)
  if (length > ACP_ELICITATION_MAX_STRING_VALUE_CHARS) return false
  if (byteLength(value) > ACP_ELICITATION_MAX_STRING_VALUE_BYTES) return false
  if (minLength !== undefined && length < minLength) return false
  if (maxLength !== undefined && length > maxLength) return false
  if (format !== undefined && !hasValidFormat(value, format)) return false
  return true
}

function parseStringProperty(
  record: Record<string, unknown>,
  required: boolean
): Pick<
  ParsedProperty,
  'type' | 'minLength' | 'maxLength' | 'format' | 'allowedValues' | 'choiceSources' | 'defaultValue'
> {
  allowedKeys(record, STRING_PROPERTY_KEYS, 'ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  const minLength = readOptionalNonNegativeInteger(record, 'minLength')
  const maxLength = readOptionalNonNegativeInteger(record, 'maxLength')
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  if (minLength !== undefined && minLength > ACP_ELICITATION_MAX_STRING_VALUE_CHARS) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  if (record.pattern !== undefined && record.pattern !== null) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  const format = parseStringFormat(record.format)
  const hasEnum = record.enum !== undefined && record.enum !== null
  const hasOneOf = record.oneOf !== undefined && record.oneOf !== null
  if (hasEnum && hasOneOf) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')

  let allowedValues: readonly string[] | undefined
  let choiceSources: readonly ParsedChoiceSource[] | undefined
  if (hasEnum) {
    if (!Array.isArray(record.enum)) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    const maximumChoices = required ? ACP_ELICITATION_MAX_OPTIONS : ACP_ELICITATION_MAX_OPTIONS - 1
    if (record.enum.length < 1 || record.enum.length > maximumChoices) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    const values: string[] = []
    for (const value of record.enum) {
      if (typeof value !== 'string') throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
      if (!isStringValueAllowed(value, minLength, maxLength, format)) {
        throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
      }
      values.push(value)
    }
    if (new Set(values).size !== values.length) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    allowedValues = values
    choiceSources = values.map((value) => ({ value }))
  } else if (hasOneOf) {
    if (!Array.isArray(record.oneOf)) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    const maximumChoices = required ? ACP_ELICITATION_MAX_OPTIONS : ACP_ELICITATION_MAX_OPTIONS - 1
    if (record.oneOf.length < 1 || record.oneOf.length > maximumChoices) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    const sources: ParsedChoiceSource[] = []
    for (const rawOption of record.oneOf) {
      if (!isRecord(rawOption)) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
      allowedKeys(rawOption, [...ENUM_OPTION_KEYS], 'ACP_ELICITATION_UNSUPPORTED_SCHEMA')
      if (typeof rawOption.const !== 'string') {
        throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
      }
      if (!isStringValueAllowed(rawOption.const, minLength, maxLength, format)) {
        throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
      }
      const title = readOptionalString(rawOption, 'title', ACP_ELICITATION_MAX_PROPERTY_TITLE_CHARS)
      if (title === undefined) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
      const description = readOptionalString(
        rawOption,
        'description',
        ACP_ELICITATION_MAX_PROPERTY_DESCRIPTION_CHARS
      )
      assertNoSecretRequest([title, description])
      sources.push({ value: rawOption.const, label: title, description })
    }
    if (new Set(sources.map((source) => source.value)).size !== sources.length) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    allowedValues = sources.map((source) => source.value)
    choiceSources = sources
  }

  let defaultValue: string | undefined
  if (record.default !== undefined && record.default !== null) {
    if (typeof record.default !== 'string') {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    defaultValue = record.default
    if (!isStringValueAllowed(defaultValue, minLength, maxLength, format)) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    if (allowedValues !== undefined && !allowedValues.includes(defaultValue)) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
  }

  if (required && allowedValues === undefined && defaultValue === undefined && maxLength === 0) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }

  return {
    type: 'string',
    minLength,
    maxLength,
    format,
    allowedValues,
    choiceSources,
    defaultValue
  }
}

function parseNumericProperty(
  record: Record<string, unknown>,
  type: 'number' | 'integer'
): Pick<ParsedProperty, 'type' | 'minimum' | 'maximum' | 'defaultValue'> {
  allowedKeys(record, NUMBER_PROPERTY_KEYS, 'ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  const integerOnly = type === 'integer'
  const minimum = readOptionalFiniteNumber(record, 'minimum', integerOnly)
  const maximum = readOptionalFiniteNumber(record, 'maximum', integerOnly)
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  let defaultValue: number | undefined
  if (record.default !== undefined && record.default !== null) {
    if (typeof record.default !== 'number' || !Number.isFinite(record.default)) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    if (integerOnly && !Number.isSafeInteger(record.default)) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    if (minimum !== undefined && record.default < minimum) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    if (maximum !== undefined && record.default > maximum) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    defaultValue = record.default
  }
  return { type, minimum, maximum, defaultValue }
}

function parseBooleanProperty(
  record: Record<string, unknown>
): Pick<ParsedProperty, 'type' | 'defaultValue'> {
  allowedKeys(record, BOOLEAN_PROPERTY_KEYS, 'ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  let defaultValue: boolean | undefined
  if (record.default !== undefined && record.default !== null) {
    if (typeof record.default !== 'boolean') {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    defaultValue = record.default
  }
  return { type: 'boolean', defaultValue }
}

function parseProperty(name: string, value: unknown, required: boolean): ParsedProperty {
  if (byteLength(name) > ACP_ELICITATION_MAX_PROPERTY_NAME_BYTES) {
    throw elicitationError('ACP_ELICITATION_LIMIT_EXCEEDED')
  }
  if (DANGEROUS_PROPERTY_NAMES.has(name) || containsControlCharacter(name)) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  assertNoSecretRequest([name])
  if (!isRecord(value)) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  const type = value.type
  if (typeof type !== 'string') throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  const title = readOptionalString(value, 'title', ACP_ELICITATION_MAX_PROPERTY_TITLE_CHARS)
  const description = readOptionalString(
    value,
    'description',
    ACP_ELICITATION_MAX_PROPERTY_DESCRIPTION_CHARS
  )
  assertNoSecretRequest([title, description])

  if (type === 'string') {
    return { name, required, title, description, ...parseStringProperty(value, required) }
  }
  if (type === 'number' || type === 'integer') {
    return { name, required, title, description, ...parseNumericProperty(value, type) }
  }
  if (type === 'boolean') {
    return { name, required, title, description, ...parseBooleanProperty(value) }
  }
  // Arrays (multi-select), object types, $refs, and unknown future types are
  // outside the supported single-value subset.
  throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
}

function parseRequiredNames(
  value: unknown,
  propertyNames: ReadonlySet<string>
): ReadonlySet<string> {
  if (value === undefined || value === null) return new Set()
  if (!Array.isArray(value)) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  const required = new Set<string>()
  for (const name of value) {
    if (typeof name !== 'string' || !propertyNames.has(name)) {
      throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    }
    if (required.has(name)) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
    required.add(name)
  }
  return required
}

function parseRequestedSchema(value: unknown): ParsedSchema {
  if (!isRecord(value)) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  assertJsonBytes(value, ACP_ELICITATION_MAX_SCHEMA_BYTES, 'ACP_ELICITATION_LIMIT_EXCEEDED')
  allowedKeys(value, [...SCHEMA_KEYS], 'ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  if (value.type !== undefined && value.type !== null && value.type !== 'object') {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  const title = readOptionalString(value, 'title', ACP_ELICITATION_MAX_SCHEMA_TITLE_CHARS)
  const description = readOptionalString(
    value,
    'description',
    ACP_ELICITATION_MAX_SCHEMA_DESCRIPTION_CHARS
  )
  assertNoSecretRequest([title, description])
  if (!isRecord(value.properties)) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  const entries = Object.entries(value.properties)
  if (entries.length < 1) throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  if (entries.length > ACP_ELICITATION_MAX_PROPERTIES) {
    throw elicitationError('ACP_ELICITATION_LIMIT_EXCEEDED')
  }
  const propertyNames = new Set(entries.map(([name]) => name))
  const required = parseRequiredNames(value.required, propertyNames)
  const properties = entries.map(([name, property]) =>
    parseProperty(name, property, required.has(name))
  )
  return { title, description, properties }
}

function normalizeBindingId(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    byteLength(value) > ACP_ELICITATION_MAX_ID_BYTES
  ) {
    throw elicitationError('ACP_ELICITATION_BINDING_MISMATCH')
  }
  return value
}

function normalizeRequestId(record: Record<string, unknown>, key: string): string | null {
  if (!Object.hasOwn(record, key) || record[key] === undefined || record[key] === null) {
    return null
  }
  const value = record[key]
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    byteLength(value) > ACP_ELICITATION_MAX_ID_BYTES
  ) {
    throw elicitationError('ACP_ELICITATION_INVALID_REQUEST')
  }
  return value
}

/**
 * Parse and validate a session-scoped ACP v1 form `elicitation/create` request.
 *
 * The parser requires exact `sessionId` and `toolCallId` binding equality. A
 * missing tool call and an explicit `null` are equivalent. URL mode,
 * request-scoped elicitations, multi-select arrays, patterns, unknown schema
 * keywords, and secret requests fail with a stable `AcpElicitationError`.
 */
export function parseAcpElicitationRequest(
  input: unknown,
  binding: AcpElicitationBinding
): AcpElicitationFormRequest {
  if (!isRecord(input)) throw elicitationError('ACP_ELICITATION_INVALID_REQUEST')
  assertJsonBytes(input, ACP_ELICITATION_MAX_REQUEST_BYTES, 'ACP_ELICITATION_LIMIT_EXCEEDED')
  if (!isRecord(binding) || typeof binding.sessionId !== 'string') {
    throw elicitationError('ACP_ELICITATION_BINDING_MISMATCH')
  }
  const expectedSessionId = normalizeBindingId(binding.sessionId)
  if (expectedSessionId === null) throw elicitationError('ACP_ELICITATION_BINDING_MISMATCH')
  const expectedToolCallId = normalizeBindingId(binding.toolCallId)
  allowedKeys(input, [...REQUEST_KEYS], 'ACP_ELICITATION_UNSUPPORTED_REQUEST')
  if (Object.hasOwn(input, 'requestId') && input.requestId !== undefined) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_REQUEST')
  }
  if (input.mode !== 'form') {
    if (input.mode === undefined) throw elicitationError('ACP_ELICITATION_INVALID_REQUEST')
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_REQUEST')
  }
  if (typeof input.sessionId !== 'string' || input.sessionId.length === 0) {
    throw elicitationError('ACP_ELICITATION_INVALID_REQUEST')
  }
  const requestSessionId = normalizeBindingId(input.sessionId)
  if (requestSessionId !== expectedSessionId) {
    throw elicitationError('ACP_ELICITATION_BINDING_MISMATCH')
  }
  const requestToolCallId = normalizeRequestId(input, 'toolCallId')
  if (requestToolCallId !== expectedToolCallId) {
    throw elicitationError('ACP_ELICITATION_BINDING_MISMATCH')
  }
  if (typeof input.message !== 'string') {
    throw elicitationError('ACP_ELICITATION_INVALID_REQUEST')
  }
  const message = normalizeMultiline(input.message)
  if (message.length === 0) throw elicitationError('ACP_ELICITATION_INVALID_REQUEST')
  if (byteLength(message) > ACP_ELICITATION_MAX_MESSAGE_BYTES) {
    throw elicitationError('ACP_ELICITATION_LIMIT_EXCEEDED')
  }
  assertNoSecretRequest([message])
  if (input.requestedSchema === undefined) {
    throw elicitationError('ACP_ELICITATION_INVALID_REQUEST')
  }
  const schema = parseRequestedSchema(input.requestedSchema)
  const finalized = finalizeProperties(schema.properties, message)
  return {
    sessionId: requestSessionId,
    toolCallId: requestToolCallId,
    message,
    title: schema.title,
    description: schema.description,
    properties: finalized.map((entry) => entry.property),
    questions: finalized.map((entry) => entry.question)
  }
}

function uniqueChoiceLabel(raw: string, used: Set<string>, fallback: string): string {
  const normalized = normalizeInline(raw)
  const base = truncateText(
    normalized.length === 0 ? fallback : normalized,
    ACP_ELICITATION_MAX_OPTION_LABEL_CHARS
  )
  let candidate = base
  for (let suffix = 2; used.has(candidate); suffix += 1) {
    const suffixText = ` (${suffix})`
    const head = truncateText(
      base,
      Math.max(1, ACP_ELICITATION_MAX_OPTION_LABEL_CHARS - suffixText.length)
    )
    candidate = `${head}${suffixText}`
  }
  used.add(candidate)
  return candidate
}

function optionDescription(raw: string | undefined, fallback: string): string {
  const normalized = raw === undefined ? '' : normalizeMultiline(raw)
  const description = normalized.length === 0 ? fallback : normalized
  return truncateText(description, ACP_ELICITATION_MAX_OPTION_DESCRIPTION_CHARS)
}

function displayValue(value: AcpElicitationValue): string {
  if (typeof value === 'string') return value.length === 0 ? '(empty)' : value
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

interface BuiltChoice {
  readonly choice: AcpElicitationChoice
  readonly description: string
}

function buildChoices(property: ParsedProperty): readonly BuiltChoice[] {
  const built: BuiltChoice[] = []
  const usedLabels = new Set<string>()
  if (!property.required) usedLabels.add(OMIT_LABEL)

  if (property.type === 'string' && property.choiceSources !== undefined) {
    for (const source of property.choiceSources) {
      const label = uniqueChoiceLabel(
        source.label ?? source.value,
        usedLabels,
        source.value.length === 0 ? 'Empty value' : 'Option'
      )
      built.push({
        choice: { label, role: 'value', value: source.value },
        description: optionDescription(source.description ?? property.description, label)
      })
    }
  } else if (property.type === 'boolean') {
    built.push(
      {
        choice: { label: 'Yes', role: 'value', value: true },
        description: 'Answer yes.'
      },
      {
        choice: { label: 'No', role: 'value', value: false },
        description: 'Answer no.'
      }
    )
  } else if (property.defaultValue !== undefined) {
    const label = uniqueChoiceLabel(
      `Use default: ${displayValue(property.defaultValue)}`,
      usedLabels,
      'Use default'
    )
    built.push({
      choice: { label, role: 'default', value: property.defaultValue },
      description: DEFAULT_DESCRIPTION
    })
  }

  if (!property.required) {
    built.push({
      choice: { label: OMIT_LABEL, role: 'omit' },
      description: OMIT_DESCRIPTION
    })
  }
  if (built.length > ACP_ELICITATION_MAX_OPTIONS) {
    throw elicitationError('ACP_ELICITATION_UNSUPPORTED_SCHEMA')
  }
  return built
}

function headerFor(property: ParsedProperty, index: number): string {
  const fallback = QUESTION_IDS[index] ?? 'q1'
  const raw = property.title ?? property.name
  const header = truncateText(normalizeInline(raw), ACP_ELICITATION_MAX_HEADER_CHARS)
  if (header.length === 0) return fallback
  if (byteLength(header) > MAX_HEADER_BYTES) return fallback
  return header
}

function constraintText(property: AcpElicitationProperty): string[] {
  const hints: string[] = []
  if (property.type === 'string' && property.allowedValues === undefined) {
    if (property.minLength !== undefined && property.maxLength !== undefined) {
      hints.push(`Length: ${property.minLength}-${property.maxLength} characters.`)
    } else if (property.minLength !== undefined) {
      hints.push(`Minimum length: ${property.minLength} characters.`)
    } else if (property.maxLength !== undefined) {
      hints.push(`Maximum length: ${property.maxLength} characters.`)
    }
    if (property.format !== undefined) hints.push(`Format: ${property.format}.`)
  }
  if (property.type === 'number' || property.type === 'integer') {
    if (property.minimum !== undefined && property.maximum !== undefined) {
      hints.push(`Range: ${property.minimum}-${property.maximum}.`)
    } else if (property.minimum !== undefined) {
      hints.push(`Minimum: ${property.minimum}.`)
    } else if (property.maximum !== undefined) {
      hints.push(`Maximum: ${property.maximum}.`)
    }
    if (property.type === 'integer') hints.push('Enter a whole number.')
  }
  if (property.defaultValue !== undefined) {
    hints.push(`Default: ${truncateText(displayValue(property.defaultValue), 80)}.`)
  }
  return hints
}

function buildQuestionText(property: AcpElicitationProperty, message: string): string {
  const parts: string[] = []
  const intro = truncateText(normalizeMultiline(message), 240)
  if (intro.length > 0) parts.push(intro)
  const label = truncateText(normalizeInline(property.title ?? property.name), 120)
  parts.push(`Field: ${label.length === 0 ? property.name : label}`)
  if (!property.required) {
    parts.push(`Optional. Choose "${OMIT_LABEL}" to leave this field out.`)
  }
  if (property.description !== undefined) {
    parts.push(truncateText(normalizeMultiline(property.description), 200))
  }
  const hints = constraintText(property)
  if (hints.length > 0) parts.push(hints.join(' '))
  return truncateText(parts.join('\n\n'), ACP_ELICITATION_MAX_QUESTION_CHARS)
}

function finalizeProperty(
  parsed: ParsedProperty,
  index: number,
  message: string
): FinalizedProperty {
  const questionId = QUESTION_IDS[index]
  if (questionId === undefined) throw elicitationError('ACP_ELICITATION_LIMIT_EXCEEDED')
  const choices = buildChoices(parsed)
  const property: AcpElicitationProperty = {
    name: parsed.name,
    questionId,
    required: parsed.required,
    type: parsed.type,
    ...(parsed.title === undefined ? {} : { title: parsed.title }),
    ...(parsed.description === undefined ? {} : { description: parsed.description }),
    ...(parsed.defaultValue === undefined ? {} : { defaultValue: parsed.defaultValue }),
    ...(parsed.allowedValues === undefined ? {} : { allowedValues: parsed.allowedValues }),
    ...(parsed.minLength === undefined ? {} : { minLength: parsed.minLength }),
    ...(parsed.maxLength === undefined ? {} : { maxLength: parsed.maxLength }),
    ...(parsed.minimum === undefined ? {} : { minimum: parsed.minimum }),
    ...(parsed.maximum === undefined ? {} : { maximum: parsed.maximum }),
    ...(parsed.format === undefined ? {} : { format: parsed.format }),
    choices: choices.map((entry) => entry.choice)
  }
  const question: AskUserArgs['questions'][number] = {
    id: questionId,
    header: headerFor(parsed, index),
    question: buildQuestionText(property, message),
    options: choices.map((entry) => ({
      label: entry.choice.label,
      description: entry.description
    }))
  }
  return { property, question }
}

function finalizeProperties(
  properties: readonly ParsedProperty[],
  message: string
): readonly FinalizedProperty[] {
  return properties.map((property, index) => finalizeProperty(property, index, message))
}

/**
 * Convert a parsed elicitation form into the existing Agent clarification shape.
 *
 * The returned questions may carry zero to four options. Required free text has
 * no options, and optional fields always append the unique
 * "Omit optional field" choice. Main's clarification validation must therefore
 * accept this bounded shape instead of the ordinary two-to-four option tool
 * schema; it must also require the omission choice to resolve to an absent
 * property rather than a fabricated value.
 */
export function toAskUserArgs(form: AcpElicitationFormRequest): AskUserArgs {
  return {
    questions: form.questions.map((question) => ({
      ...question,
      options: question.options.map((option) => ({ ...option }))
    }))
  }
}

/**
 * Bounds display-only headers from direct ACP `ask_user` tool calls before the
 * shared request contract validates them. Question bodies and options are not
 * rewritten, and Main still validates the resulting typed request.
 */
export function boundAcpAskUserArgs(args: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(args.questions)) return args
  let changed = false
  const questions = args.questions.map((value) => {
    if (!isRecord(value) || typeof value.header !== 'string') return value
    const normalized = normalizeInline(value.header)
    const header = truncateText(normalized, ACP_ELICITATION_MAX_HEADER_CHARS) || 'Question'
    if (header === value.header) return value
    changed = true
    return { ...value, header }
  })
  return changed ? { ...args, questions } : args
}

function invalidAnswer(): AcpElicitationError {
  return elicitationError('ACP_ELICITATION_INVALID_ANSWER')
}

function matchesStringProperty(property: AcpElicitationProperty, value: string): boolean {
  if (!isStringValueAllowed(value, property.minLength, property.maxLength, property.format)) {
    return false
  }
  if (property.allowedValues !== undefined && !property.allowedValues.includes(value)) {
    return false
  }
  return true
}

function validatePropertyValue(
  property: AcpElicitationProperty,
  value: AcpElicitationValue
): AcpElicitationValue {
  if (property.type === 'string') {
    if (typeof value !== 'string' || !matchesStringProperty(property, value)) {
      throw invalidAnswer()
    }
    return value
  }
  if (property.type === 'boolean') {
    if (typeof value !== 'boolean') throw invalidAnswer()
    return value
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) throw invalidAnswer()
  if (property.type === 'integer' && !Number.isSafeInteger(value)) throw invalidAnswer()
  if (property.minimum !== undefined && value < property.minimum) throw invalidAnswer()
  if (property.maximum !== undefined && value > property.maximum) throw invalidAnswer()
  return value
}

const JSON_NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u

function parseCustomValue(property: AcpElicitationProperty, raw: string): AcpElicitationValue {
  const value = raw.trim()
  if (value.length === 0) throw invalidAnswer()
  if (property.type === 'string') {
    return validatePropertyValue(property, value)
  }
  if (property.type === 'boolean') {
    const normalized = value.toLowerCase()
    if (normalized === 'true') return validatePropertyValue(property, true)
    if (normalized === 'false') return validatePropertyValue(property, false)
    throw invalidAnswer()
  }
  if (!JSON_NUMBER_PATTERN.test(value)) throw invalidAnswer()
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) throw invalidAnswer()
  return validatePropertyValue(property, numeric)
}

function findChoice(
  property: AcpElicitationProperty,
  label: string
): AcpElicitationChoice | undefined {
  return property.choices.find((choice) => choice.label === label)
}

/**
 * Convert a completed WriteLLM clarification result into an ACP form accept
 * response. Every answer is validated against its original property schema;
 * optional omissions are dropped instead of being replaced with fabricated
 * values. Decline and cancel are separate stable results and are never derived
 * here.
 */
export function toAcpElicitationAcceptResult(
  form: AcpElicitationFormRequest,
  result: AskUserResult
): AcpElicitationAcceptResult {
  if (!isRecord(result) || !Array.isArray(result.answers)) throw invalidAnswer()
  if (result.answers.length !== form.properties.length) throw invalidAnswer()
  const content: Record<string, AcpElicitationValue> = {}
  for (const [index, property] of form.properties.entries()) {
    const answer = result.answers[index]
    if (!isRecord(answer)) throw invalidAnswer()
    if (answer.questionId !== property.questionId) throw invalidAnswer()
    if (typeof answer.value !== 'string' || answer.value.length === 0) throw invalidAnswer()
    if (answer.kind === 'option') {
      const choice = findChoice(property, answer.value)
      if (choice === undefined) throw invalidAnswer()
      if (choice.role === 'omit') {
        if (property.required) throw invalidAnswer()
        continue
      }
      content[property.name] = validatePropertyValue(property, choice.value)
      continue
    }
    if (answer.kind !== 'custom') throw invalidAnswer()
    content[property.name] = parseCustomValue(property, answer.value)
  }
  for (const property of form.properties) {
    if (property.required && !Object.hasOwn(content, property.name)) throw invalidAnswer()
  }
  const contentBytes = byteLength(jsonText(content, 'ACP_ELICITATION_INVALID_ANSWER'))
  if (contentBytes > ACP_ELICITATION_MAX_CONTENT_BYTES) {
    throw elicitationError('ACP_ELICITATION_LIMIT_EXCEEDED')
  }
  return { action: 'accept', content }
}
