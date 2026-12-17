import { onTestFinished } from 'vitest'
import { KnowledgeImportService } from '../knowledge/knowledge-import-service'
import { createTestProject } from '../project/project-database.test-support'
import { ReferenceLibraryService } from './reference-library-service'

export async function createReferenceProject() {
  const { root, projectRoot, manifest, database, log } = await createTestProject('references')
  const library = new ReferenceLibraryService({ database, log })
  const imports = new KnowledgeImportService({
    projectRoot,
    projectId: manifest.projectId,
    database,
    log,
    onStored: (item, context) => {
      if (context.ensureIncompleteReference) library.ensureIncompleteForKnowledge(item)
    }
  })
  onTestFinished(() => imports.cancelAll())
  return { root, projectId: manifest.projectId, database, log, imports, library }
}
