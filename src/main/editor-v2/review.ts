import { AsyncLocalStorage } from 'node:async_hooks'
import type Database from 'better-sqlite3'

import type { OpenedDatabase } from '../db/open-database'

type ReviewDatabase = Pick<OpenedDatabase<unknown>, 'read'>
type Diagnostic = { code: string; line?: number }
const diagnostics = new WeakMap<Database.Database, Diagnostic>()
export function lastV2Diagnostic(db: Database.Database): Diagnostic | null {
  return diagnostics.get(db) ?? null
}
export function recordV2Diagnostic(db: Database.Database, diagnostic: Diagnostic | null): void {
  if (diagnostic) diagnostics.set(db, diagnostic)
  else diagnostics.delete(db)
}

interface Review {
  database: ReviewDatabase
  proposalId: string
  check: (db: Database.Database) => void
  active: boolean
}
const reviews = new AsyncLocalStorage<Review>()

/** Only the pending decision call may consume this grant, once, in its write transaction. */
export function assertV2Reviewed(db: Database.Database, proposalId: string): void {
  const review = reviews.getStore()
  if (
    !review?.active ||
    !review.database.read((current) => current === db) ||
    review.proposalId !== proposalId ||
    !db.inTransaction
  )
    throw new Error('Review the rendered proposal before acceptance')
  review.active = false
  review.check(db)
}

export async function withV2Review(
  database: ReviewDatabase,
  proposalId: string,
  check: (db: Database.Database) => void,
  decide: () => Promise<void>
): Promise<void> {
  const review = { database, proposalId, check, active: true }
  try {
    await reviews.run(review, decide)
  } finally {
    review.active = false
  }
}
