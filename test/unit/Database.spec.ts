import { describeDatabase } from '#test/contract/describeDatabase'
import { createTestDatabase } from '#test/fakes/createTestDatabase'

describeDatabase('PGlite', createTestDatabase)
