import type { V2Fragment } from '../../shared/contracts/editor-v2'

export interface V2Section {
  sectionId: string
  revisionId: string
  fragments: V2Fragment[]
}
export interface V2MapEntry {
  file: string
  line: number
  sectionId: string
  revisionId: string
  fragmentId: string
  start: number
  end: number
}
export interface V2Snapshot {
  files: Map<string, Buffer>
  digest: string
  map: V2MapEntry[]
  sections: V2Section[]
}
export interface V2Position {
  file: string
  line: number
  page: number
  x: number
  y: number
}
export interface V2Output {
  pdf: Buffer
  positions: V2Position[]
  warnings: string[]
}
export interface V2Compiler {
  identity: string
  compile(snapshot: V2Snapshot, signal: AbortSignal): Promise<V2Output>
}
